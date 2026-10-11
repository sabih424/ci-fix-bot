import { describe, expect, it } from 'vitest';
import { policyFor, resolveTarget } from '../src/github/context.js';

const sha = 'b'.repeat(40);

describe('resolveTarget: pull_request (Mode A)', () => {
  const payload = (headRepo: string | null) => ({
    pull_request: {
      number: 7,
      head: { sha, ref: 'feat', repo: headRepo ? { full_name: headRepo } : null },
    },
  });

  it('reads the current run for a same-repo PR', () => {
    const r = resolveTarget('pull_request', payload('o/r'), 'o', 'r', 99);
    expect(r).toMatchObject({
      ok: true,
      target: { runId: 99, prNumber: 7, headSha: sha, isFork: false, mode: 'in-workflow' },
    });
  });

  it('flags forks, including deleted forks', () => {
    for (const head of ['someone/r', null]) {
      const r = resolveTarget('pull_request', payload(head), 'o', 'r', 99);
      expect(r.ok && r.target.isFork).toBe(true);
    }
  });

  it('refuses pull_request_target', () => {
    const r = resolveTarget('pull_request_target', payload('o/r'), 'o', 'r', 1);
    expect(r.ok).toBe(false);
  });
});

describe('resolveTarget: workflow_run (Mode B)', () => {
  const wr = (over: Record<string, unknown>) => ({
    workflow_run: {
      id: 5,
      head_sha: sha,
      head_branch: 'feat',
      conclusion: 'failure',
      event: 'pull_request',
      head_repository: { full_name: 'o/r' },
      pull_requests: [{ number: 3 }],
      ...over,
    },
  });

  it('reads the triggering run', () => {
    const r = resolveTarget('workflow_run', wr({}), 'o', 'r', 1);
    expect(r).toMatchObject({
      ok: true,
      target: { runId: 5, prNumber: 3, mode: 'workflow_run', isFork: false },
    });
  });

  it('leaves the PR number empty for forks so it is looked up by branch', () => {
    const r = resolveTarget(
      'workflow_run',
      wr({ pull_requests: [], head_repository: { full_name: 'x/r' } }),
      'o',
      'r',
      1,
    );
    expect(r.ok && r.target.prNumber).toBeNull();
    expect(r.ok && r.target.isFork).toBe(true);
  });

  it('skips successful runs and non-PR runs', () => {
    expect(resolveTarget('workflow_run', wr({ conclusion: 'success' }), 'o', 'r', 1).ok).toBe(
      false,
    );
    expect(resolveTarget('workflow_run', wr({ event: 'push' }), 'o', 'r', 1).ok).toBe(false);
  });

  it('ignores other events', () => {
    expect(resolveTarget('push', {}, 'o', 'r', 1).ok).toBe(false);
  });
});

describe('policyFor', () => {
  const target = (isFork: boolean) => ({
    owner: 'o',
    repo: 'r',
    runId: 1,
    mode: 'in-workflow' as const,
    prNumber: 1,
    headSha: sha,
    headRepo: 'o/r',
    headBranch: 'b',
    isFork,
  });

  it('never verifies fork code, even when allowed to comment', () => {
    expect(
      policyFor(target(true), { verify: true, allowForkPrs: true, hasWorkspace: true }),
    ).toEqual({ proceed: true, verify: false, reason: null });
  });

  it('skips forks by default', () => {
    expect(
      policyFor(target(true), { verify: true, allowForkPrs: false, hasWorkspace: true }).proceed,
    ).toBe(false);
  });

  it('verifies same-repo PRs only with a head checkout and verify on', () => {
    expect(
      policyFor(target(false), { verify: true, allowForkPrs: false, hasWorkspace: true }).verify,
    ).toBe(true);
    expect(
      policyFor(target(false), { verify: true, allowForkPrs: false, hasWorkspace: false }).verify,
    ).toBe(false);
    expect(
      policyFor(target(false), { verify: false, allowForkPrs: false, hasWorkspace: true }).verify,
    ).toBe(false);
  });
});
