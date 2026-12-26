/**
 * Thin wrappers over the GitHub REST calls the action needs. Everything
 * read here (logs, files, patches) is treated as untrusted data.
 */
import type * as github from '@actions/github';
import { parsePatchHunks, type HunkRange } from '../core/diffmap.js';

export type Octokit = ReturnType<typeof github.getOctokit>;

export interface FailedJob {
  id: number;
  name: string;
  failedStep: string | null;
  url: string | null;
}

// test > type > lint > format > anything else (SPEC 7.1).
function specificity(name: string): number {
  const n = name.toLowerCase();
  if (/test|pytest/.test(n)) return 0;
  if (/type|mypy|pyright/.test(n)) return 1;
  if (/lint|ruff|flake8/.test(n)) return 2;
  if (/format|black/.test(n)) return 3;
  return 4;
}

export async function listFailedJobs(
  octokit: Octokit,
  owner: string,
  repo: string,
  runId: number,
  max = 2,
): Promise<FailedJob[]> {
  const jobs = await octokit.paginate(octokit.rest.actions.listJobsForWorkflowRun, {
    owner,
    repo,
    run_id: runId,
    filter: 'latest',
    per_page: 100,
  });
  return jobs
    .filter((j) => j.conclusion === 'failure')
    .map((j) => {
      const step = j.steps?.find((s) => s.conclusion === 'failure');
      return { id: j.id, name: j.name, failedStep: step?.name ?? null, url: j.html_url ?? null };
    })
    .sort(
      (a, b) =>
        specificity(`${a.name} ${a.failedStep ?? ''}`) -
        specificity(`${b.name} ${b.failedStep ?? ''}`),
    )
    .slice(0, max);
}

/** Download a job's log. GitHub answers with a short-lived redirect, which fetch follows straight away. */
export async function downloadJobLog(
  octokit: Octokit,
  owner: string,
  repo: string,
  jobId: number,
): Promise<string> {
  const res = await octokit.rest.actions.downloadJobLogsForWorkflowRun({
    owner,
    repo,
    job_id: jobId,
  });
  const data: unknown = res.data;
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (ArrayBuffer.isView(data))
    return new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  throw new Error(`unexpected log payload type for job ${String(jobId)}`);
}

export interface PrFile {
  path: string;
  status: string;
  hunks: HunkRange[];
}

export async function listPrFiles(
  octokit: Octokit,
  owner: string,
  repo: string,
  pull: number,
): Promise<PrFile[]> {
  const files = await octokit.paginate(octokit.rest.pulls.listFiles, {
    owner,
    repo,
    pull_number: pull,
    per_page: 100,
  });
  return files.map((f) => ({
    path: f.filename,
    status: f.status,
    hunks: parsePatchHunks(f.patch),
  }));
}

/**
 * Find the open PR whose head is this commit (workflow_run payloads omit pull_requests for forks).
 * Null when the branch has moved on: that push has a run of its own.
 */
export async function findPrForHead(
  octokit: Octokit,
  owner: string,
  repo: string,
  headRepo: string | null,
  branch: string | null,
  sha: string,
): Promise<number | null> {
  if (!branch) return null;
  const headOwner = headRepo?.split('/')[0] ?? owner;
  const prs = await octokit.rest.pulls.list({
    owner,
    repo,
    state: 'open',
    head: `${headOwner}:${branch}`,
    per_page: 10,
  });
  return prs.data.find((p) => p.head.sha === sha)?.number ?? null;
}

/** Fetch a file's text at a commit, as data. Returns null for missing, binary or huge files. */
export async function fetchFileAt(
  octokit: Octokit,
  owner: string,
  repo: string,
  path: string,
  ref: string,
): Promise<string | null> {
  try {
    const res = await octokit.rest.repos.getContent({ owner, repo, path, ref });
    const d = res.data;
    if (Array.isArray(d) || d.type !== 'file' || !('content' in d)) return null;
    if (d.size > 512 * 1024) return null;
    const text = Buffer.from(d.content, 'base64').toString('utf8');
    return text.includes('\u0000') ? null : text;
  } catch {
    return null;
  }
}
