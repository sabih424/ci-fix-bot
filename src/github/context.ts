/**
 * Work out which run, PR and commit we are looking at, and whether the PR
 * comes from a fork. Pure: takes the event name and payload.
 */
export interface RunTarget {
  owner: string;
  repo: string;
  /** Run whose failed jobs we read. */
  runId: number;
  mode: 'in-workflow' | 'workflow_run';
  prNumber: number | null;
  headSha: string;
  /** owner/name of the PR head repo; null when GitHub no longer knows it (deleted fork). */
  headRepo: string | null;
  headBranch: string | null;
  isFork: boolean;
}

export type ResolveResult = { ok: true; target: RunTarget } | { ok: false; reason: string };

interface Payload {
  pull_request?: {
    number?: number;
    head?: { sha?: string; ref?: string; repo?: { full_name?: string } | null };
  };
  workflow_run?: {
    id?: number;
    head_sha?: string;
    head_branch?: string | null;
    conclusion?: string | null;
    event?: string;
    head_repository?: { full_name?: string } | null;
    pull_requests?: { number?: number }[];
  };
}

export function resolveTarget(
  eventName: string,
  payload: unknown,
  owner: string,
  repo: string,
  currentRunId: number,
): ResolveResult {
  const p = (payload ?? {}) as Payload;
  const base = `${owner}/${repo}`;

  if (eventName === 'pull_request' || eventName === 'pull_request_target') {
    if (eventName === 'pull_request_target') {
      return {
        ok: false,
        reason:
          'pull_request_target is not supported: it runs with secrets on untrusted code. Use pull_request (Mode A) or workflow_run (Mode B).',
      };
    }
    const pr = p.pull_request;
    const sha = pr?.head?.sha;
    if (!pr?.number || !sha)
      return { ok: false, reason: 'pull_request payload has no PR number or head SHA' };
    const headRepo = pr.head?.repo?.full_name ?? null;
    return {
      ok: true,
      target: {
        owner,
        repo,
        runId: currentRunId,
        mode: 'in-workflow',
        prNumber: pr.number,
        headSha: sha,
        headRepo,
        headBranch: pr.head?.ref ?? null,
        isFork: headRepo !== base,
      },
    };
  }

  if (eventName === 'workflow_run') {
    const wr = p.workflow_run;
    if (!wr?.id || !wr.head_sha)
      return { ok: false, reason: 'workflow_run payload has no run id or head SHA' };
    if (wr.conclusion !== 'failure')
      return {
        ok: false,
        reason: `triggering run concluded '${wr.conclusion ?? 'unknown'}', not 'failure'`,
      };
    if (wr.event !== 'pull_request')
      return {
        ok: false,
        reason: `triggering run came from '${wr.event ?? 'unknown'}', not a pull request`,
      };
    const headRepo = wr.head_repository?.full_name ?? null;
    return {
      ok: true,
      target: {
        owner,
        repo,
        runId: wr.id,
        mode: 'workflow_run',
        // Empty for fork PRs; looked up by branch later.
        prNumber: wr.pull_requests?.[0]?.number ?? null,
        headSha: wr.head_sha,
        headRepo,
        headBranch: wr.head_branch ?? null,
        isFork: headRepo !== base,
      },
    };
  }

  return {
    ok: false,
    reason: `event '${eventName}' is not handled; run on pull_request or workflow_run`,
  };
}

/** Decide what the run may do for this target. */
export function policyFor(
  target: RunTarget,
  cfg: { verify: boolean; allowForkPrs: boolean; hasWorkspace: boolean },
): {
  proceed: boolean;
  verify: boolean;
  reason: string | null;
} {
  if (target.isFork && !cfg.allowForkPrs) {
    return {
      proceed: false,
      verify: false,
      reason: 'PR comes from a fork and allow-fork-prs is false',
    };
  }
  // Never execute fork code; in workflow_run mode never execute PR code at all
  // unless it is a same-repo PR and verify was asked for explicitly.
  const verify = cfg.verify && !target.isFork && cfg.hasWorkspace;
  return { proceed: true, verify, reason: null };
}
