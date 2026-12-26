/**
 * Posting: one sticky comment per PR (edited on each new head SHA) and one
 * review holding the suggested changes.
 */
import { MARKER_PREFIX, markerSha } from '../core/render.js';
import type { Octokit } from './api.js';

export interface ExistingComment {
  id: number;
  sha: string | null;
  url: string;
}

export async function findStickyComment(
  octokit: Octokit,
  owner: string,
  repo: string,
  pr: number,
): Promise<ExistingComment | null> {
  const comments = await octokit.paginate(octokit.rest.issues.listComments, {
    owner,
    repo,
    issue_number: pr,
    per_page: 100,
  });
  // Only trust comments written by a bot account, so a human can't plant a marker to suppress us,
  // and only when they open with the marker, so a bot quoting someone's text can't either.
  const mine = comments.filter((c) => c.body?.startsWith(MARKER_PREFIX) && c.user?.type === 'Bot');
  const last = mine[mine.length - 1];
  return last ? { id: last.id, sha: markerSha(last.body ?? ''), url: last.html_url } : null;
}

export async function upsertComment(
  octokit: Octokit,
  owner: string,
  repo: string,
  pr: number,
  body: string,
  existing: ExistingComment | null,
): Promise<string> {
  if (existing) {
    const res = await octokit.rest.issues.updateComment({
      owner,
      repo,
      comment_id: existing.id,
      body,
    });
    return res.data.html_url;
  }
  const res = await octokit.rest.issues.createComment({ owner, repo, issue_number: pr, body });
  return res.data.html_url;
}

export interface SuggestionComment {
  path: string;
  startLine: number;
  endLine: number;
  body: string;
}

export async function postSuggestions(
  octokit: Octokit,
  owner: string,
  repo: string,
  pr: number,
  headSha: string,
  comments: SuggestionComment[],
): Promise<void> {
  if (comments.length === 0) return;
  await octokit.rest.pulls.createReview({
    owner,
    repo,
    pull_number: pr,
    commit_id: headSha,
    event: 'COMMENT',
    comments: comments.map((c) =>
      c.startLine === c.endLine
        ? { path: c.path, line: c.endLine, side: 'RIGHT' as const, body: c.body }
        : {
            path: c.path,
            start_line: c.startLine,
            line: c.endLine,
            start_side: 'RIGHT' as const,
            side: 'RIGHT' as const,
            body: c.body,
          },
    ),
  });
}

/** Turn a 403/404 from GitHub into a message that names the missing permission. */
export function permissionHint(err: unknown, action: string, permission: string): string {
  const status = (err as { status?: number } | null)?.status;
  const msg = err instanceof Error ? err.message : String(err);
  if (status === 403 || status === 404) {
    return `${action} failed (HTTP ${String(status)}). The workflow token needs '${permission}'. Add it under 'permissions:' in the job. (${msg})`;
  }
  return `${action} failed: ${msg}`;
}
