import { describe, expect, it } from 'vitest';
import { findPrForHead, type Octokit } from '../src/github/api.js';
import { findStickyComment } from '../src/github/post.js';
import { marker } from '../src/core/render.js';
import { reduceLog } from '../src/core/reduce.js';

const SHA = 'a'.repeat(40);

describe('findPrForHead', () => {
  const octokit = (heads: { number: number; sha: string }[]): Octokit =>
    ({
      rest: {
        pulls: {
          list: () =>
            Promise.resolve({
              data: heads.map((h) => ({ number: h.number, head: { sha: h.sha } })),
            }),
        },
      },
    }) as unknown as Octokit;

  it('returns only the PR whose head is the commit that ran', async () => {
    const prs = [
      { number: 1, sha: 'b'.repeat(40) },
      { number: 2, sha: SHA },
    ];
    expect(await findPrForHead(octokit(prs), 'o', 'r', null, 'x', SHA)).toBe(2);
    expect(await findPrForHead(octokit(prs.slice(0, 1)), 'o', 'r', null, 'x', SHA)).toBeNull();
  });
});

describe('findStickyComment', () => {
  it('ignores comments that only quote the marker', async () => {
    const comments = [
      { id: 1, body: `${marker(SHA)}\nours`, user: { type: 'Bot' }, html_url: 'u1' },
      { id: 2, body: `> ${marker(SHA)}`, user: { type: 'Bot' }, html_url: 'u2' },
      { id: 3, body: marker(SHA), user: { type: 'User' }, html_url: 'u3' },
    ];
    const octokit = {
      paginate: () => Promise.resolve(comments),
      rest: { issues: { listComments: null } },
    } as unknown as Octokit;
    expect(await findStickyComment(octokit, 'o', 'r', 1)).toMatchObject({ id: 1, sha: SHA });
  });
});

describe('reduceLog', () => {
  it('leaves no half token where a long line is cut', () => {
    const token = 'ghp_' + 'a1B2c3D4'.repeat(5);
    const log = `error: ${'x '.repeat(290)}${token} tail ${'y '.repeat(100)}\n`;
    expect(reduceLog(log, { maxChars: 5000 }).reduced).not.toContain('ghp_');
  });
});
