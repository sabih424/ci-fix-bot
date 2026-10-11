import * as core from '@actions/core';
import * as github from '@actions/github';
import { INPUT_NAMES, parseConfig, type Config, type RawInputs } from './config.js';
import { classify } from './core/classify.js';
import { canSuggest, type HunkRange } from './core/diffmap.js';
import { reduceLog } from './core/reduce.js';
import {
  MARKER_PREFIX,
  renderComment,
  renderStepSummary,
  renderSuggestionBody,
  type CommentInput,
} from './core/render.js';
import { prefetchReader, wantedPaths, workspaceReader } from './files.js';
import {
  downloadJobLog,
  fetchFileAt,
  findPrForHead,
  listFailedJobs,
  listPrFiles,
  type FailedJob,
  type Octokit,
} from './github/api.js';
import { policyFor, resolveTarget, type RunTarget } from './github/context.js';
import {
  findStickyComment,
  permissionHint,
  postSuggestions,
  upsertComment,
  type ExistingComment,
} from './github/post.js';
import { DEFAULT_PRICES, parsePriceOverrides } from './llm/costs.js';
import { createClient, Meter, missingKey } from './llm/index.js';
import { runPipeline, type PipelineResult } from './pipeline.js';
import { VERSION } from './version.js';
import { execRunner, gitDirtyPaths, verifyFixes } from './verify/verify.js';

function readInputs(): RawInputs {
  const raw = {} as RawInputs;
  for (const name of INPUT_NAMES) raw[name] = core.getInput(name);
  return raw;
}

/** Input values plus values of sensitive-looking env vars: all are scrubbed from anything we send or post. */
function knownSecrets(config: Config): string[] {
  const values = [config.apiKey, config.githubToken];
  for (const [k, v] of Object.entries(process.env)) {
    if (v && v.length >= 8 && /KEY|TOKEN|SECRET|PASSWORD/i.test(k)) values.push(v);
  }
  return values.filter((v) => v.length >= 4);
}

async function workspaceAtHead(workspace: string | undefined, headSha: string): Promise<boolean> {
  if (!workspace) return false;
  const r = await execRunner(['git', 'rev-parse', 'HEAD'], workspace, 15_000);
  return r.exitCode === 0 && r.output.trim() === headSha;
}

interface JobRun {
  config: Config;
  target: RunTarget;
  prFiles: { path: string; hunks: HunkRange[] }[];
  local: boolean;
  verifyAllowed: boolean;
  meter: Meter;
  secrets: string[];
}

async function diagnoseJob(octokit: Octokit, job: FailedJob, r: JobRun): Promise<PipelineResult> {
  const { owner, repo } = r.target;
  const rawLog = await downloadJobLog(octokit, owner, repo, job.id);
  const workspace = process.env.GITHUB_WORKSPACE ?? '';
  const roots = workspace ? [workspace] : [];

  let readFile: (p: string) => string | null;
  if (r.local) {
    readFile = workspaceReader(workspace);
  } else {
    // Read PR files through the API as data; nothing from the PR is executed.
    const pre = classify(reduceLog(rawLog, { maxChars: r.config.maxLogChars }).reduced, { roots });
    readFile = await prefetchReader(
      wantedPaths(
        pre,
        r.prFiles.map((f) => f.path),
      ),
      (p) => fetchFileAt(octokit, owner, repo, p, r.target.headSha),
    );
  }

  const hunks = new Map(r.prFiles.map((f) => [f.path, f.hunks]));
  return runPipeline({
    rawLog,
    roots,
    readFile,
    changed: r.prFiles.map((f) => ({
      path: f.path,
      hunks: f.hunks.map((h) => ({ start: h.start, end: h.end })),
    })),
    meter: r.meter,
    mode: r.config.mode,
    maxLogChars: r.config.maxLogChars,
    maxContextChars: r.config.maxContextChars,
    maxFixes: r.config.maxFixes,
    knownSecrets: r.secrets,
    ...(r.verifyAllowed
      ? {
          verify: (cls, c, fixes) =>
            verifyFixes({
              workspace,
              failureClass: cls,
              classification: c,
              fixes,
              dirtyPaths: gitDirtyPaths,
            }),
        }
      : {}),
    canSuggest: (file, s, e) => canSuggest(hunks.get(file) ?? [], s, e),
    log: (m) => {
      core.info(m);
    },
  });
}

function commentBody(inputs: CommentInput[]): string {
  return inputs
    .map((i, k) =>
      k === 0
        ? renderComment(i)
        : renderComment(i)
            .split('\n')
            .filter((l) => !l.startsWith(MARKER_PREFIX))
            .join('\n'),
    )
    .join('\n\n---\n\n');
}

async function run(): Promise<void> {
  const config = parseConfig(readInputs());
  if (config.apiKey) core.setSecret(config.apiKey);
  core.setSecret(config.githubToken);
  const secrets = knownSecrets(config);
  for (const s of secrets) core.setSecret(s);

  const ctx = github.context;
  const resolved = resolveTarget(
    ctx.eventName,
    ctx.payload,
    ctx.repo.owner,
    ctx.repo.repo,
    ctx.runId,
  );
  if (!resolved.ok) {
    core.notice(`ci-fix-bot: nothing to do (${resolved.reason}).`);
    return;
  }
  const target = resolved.target;
  if (missingKey(config)) {
    core.notice('ci-fix-bot: no API key available (secrets are not passed to fork PRs). Skipping.');
    return;
  }

  const octokit = github.getOctokit(config.githubToken);
  const { owner, repo } = target;
  target.prNumber ??= await findPrForHead(
    octokit,
    owner,
    repo,
    target.headRepo,
    target.headBranch,
    target.headSha,
  );
  const pr = target.prNumber;
  if (pr === null) {
    core.notice('ci-fix-bot: could not find an open PR for this run. Skipping.');
    return;
  }

  const local =
    target.mode === 'in-workflow' &&
    (await workspaceAtHead(process.env.GITHUB_WORKSPACE, target.headSha));
  const policy = policyFor(target, {
    verify: config.verify,
    allowForkPrs: config.allowForkPrs,
    hasWorkspace: local,
  });
  if (!policy.proceed) {
    core.notice(`ci-fix-bot: skipping (${policy.reason ?? 'policy'}).`);
    return;
  }

  let existing: ExistingComment | null;
  try {
    existing = await findStickyComment(octokit, owner, repo, pr);
  } catch (err) {
    throw new Error(permissionHint(err, 'Reading PR comments', 'pull-requests: write'), {
      cause: err,
    });
  }
  if (existing?.sha === target.headSha) {
    core.notice(`ci-fix-bot: already commented on ${target.headSha.slice(0, 7)}. Skipping.`);
    core.setOutput('comment-url', existing.url);
    return;
  }

  let jobs: FailedJob[];
  try {
    jobs = await listFailedJobs(octokit, owner, repo, target.runId);
  } catch (err) {
    throw new Error(permissionHint(err, 'Listing workflow jobs', 'actions: read'), { cause: err });
  }
  if (jobs.length === 0) {
    core.notice('ci-fix-bot: no failed jobs found in this run.');
    return;
  }
  const prFiles = await listPrFiles(octokit, owner, repo, pr);
  const prices = { ...DEFAULT_PRICES, ...parsePriceOverrides(process.env.CI_FIX_BOT_PRICES) };
  const meter = new Meter(createClient(config), config.baseUrl, { prices });
  const notes: string[] = [];
  if (target.isFork) notes.push('Fork PR: fixes were not verified and no PR code was run.');
  else if (!policy.verify && config.mode === 'suggest' && config.verify) {
    notes.push('Fixes were not verified: the workspace is not a checkout of the PR head commit.');
  }

  const jobRun: JobRun = {
    config,
    target,
    prFiles,
    local,
    verifyAllowed: policy.verify,
    meter,
    secrets,
  };
  const sections: { job: FailedJob; result: PipelineResult }[] = [];
  for (const job of jobs) {
    core.info(`ci-fix-bot: analysing job '${job.name}' (step '${job.failedStep ?? 'unknown'}')`);
    const result = await diagnoseJob(octokit, job, jobRun);
    sections.push({ job, result });
    // A second job is only worth the tokens when the first produced nothing usable.
    if (result.diagnosis && (config.mode === 'diagnose' || result.fixes.length > 0)) break;
  }

  const usage = {
    model: config.model,
    inputTokens: meter.inputTokens,
    outputTokens: meter.outputTokens,
    costUsd: meter.costUsd,
    latencyMs: meter.latencyMs,
  };
  const inputs: CommentInput[] = sections.map(({ job, result }) => ({
    repo: `${owner}/${repo}`,
    headSha: target.headSha,
    jobName: job.name,
    stepName: job.failedStep,
    classification: result.classification,
    diagnosis: result.diagnosis,
    diagnosisError: result.diagnosisError,
    fixes: result.fixes,
    cannotFixReason: result.cannotFixReason,
    mode: config.mode,
    reducedLog: result.sentLog,
    usage,
    version: VERSION,
    notes,
  }));

  // Suggestions first, so the comment can fall back to inline diffs if GitHub rejects the review.
  const suggestions = sections.flatMap(({ result }) =>
    result.fixes
      .filter((f) => f.placement === 'suggestion' && f.status !== 'failed_verification')
      .map((f) => {
        const fix = result.acceptedFixes.find(
          (a) => a.file === f.file && a.start_line === f.startLine && a.end_line === f.endLine,
        );
        return {
          path: f.file,
          startLine: f.startLine,
          endLine: f.endLine,
          body: renderSuggestionBody(f, fix?.replacement ?? ''),
        };
      }),
  );
  try {
    await postSuggestions(octokit, owner, repo, pr, target.headSha, suggestions);
  } catch (err) {
    core.warning(permissionHint(err, 'Posting suggested changes', 'pull-requests: write'));
    for (const i of inputs) for (const f of i.fixes) f.placement = 'comment';
  }

  let url: string;
  try {
    url = await upsertComment(octokit, owner, repo, pr, commentBody(inputs), existing);
  } catch (err) {
    throw new Error(permissionHint(err, 'Posting the PR comment', 'pull-requests: write'), {
      cause: err,
    });
  }

  const first = sections[0]?.result;
  const cls = first?.diagnosis?.failure_class ?? first?.classification.failureClass ?? 'other';
  const verified = sections.reduce(
    (n, s) => n + s.result.fixes.filter((f) => f.status === 'verified').length,
    0,
  );
  core.setOutput('failure-class', cls);
  core.setOutput('verified-count', String(verified));
  core.setOutput('comment-url', url);
  const firstInput = inputs[0];
  if (firstInput) await core.summary.addRaw(renderStepSummary(firstInput, url)).write();
  for (const s of sections) {
    const st = s.result.reduceStats;
    core.info(
      `ci-fix-bot: ${s.job.name}: log ${String(st.rawChars)} -> ${String(st.reducedChars)} chars, class ${s.result.classification.failureClass}, ` +
        `${String(s.result.fixes.length)} fixes, ${String(s.result.rejected.length)} rejected, ${String(s.result.redactions)} redactions`,
    );
  }
}

run().catch((error: unknown) => {
  core.setFailed(error instanceof Error ? error.message : String(error));
});
