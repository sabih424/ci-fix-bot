import { describe, expect, it } from 'vitest';
import { classify } from '../src/core/classify.js';
import {
  codeBlock,
  marker,
  markerSha,
  renderComment,
  sanitizeCell,
  sanitizeText,
  renderSuggestionBody,
  suggestionBlock,
  type CommentInput,
} from '../src/core/render.js';

describe('sanitizeText', () => {
  it('removes links, images and raw HTML', () => {
    const t = sanitizeText(
      'see [docs](https://phish.example) ![x](https://t.example/p.gif) <img src=x onerror=alert(1)> <b>bold</b>',
    );
    expect(t).not.toMatch(/https?:|<img|<b>|onerror=alert\(1\)>/);
    expect(t).toContain('docs');
  });

  it('leaves no tag when tags are nested in each other', () => {
    expect(sanitizeText('a <scr<b></b>ipt>x')).not.toMatch(/[<>]/);
    expect(sanitizeText('<'.repeat(1200))).not.toContain('<');
  });

  it('neutralises bare URLs and javascript: URLs', () => {
    expect(sanitizeText('go to https://evil.example/a and javascript:alert(1)')).not.toMatch(
      /https:\/\/|javascript:/,
    );
  });

  it.each([
    '[a\\]b](https\\://evil.example)',
    '[[x](y)](//evil.example)',
    '[x]<b></b>(//evil.example)',
    '[x][1]\n\n[1]: //evil.example',
    '_https://evil.example',
    '_www.evil.example',
  ])('leaves no working link in %s', (text) => {
    expect(sanitizeText(text)).not.toMatch(/\][([:]|https?\\*:|www\\*\./);
  });

  it('keeps ordinary code text', () => {
    expect(sanitizeText('`f(a[0])` got metadata: 3')).toBe('`f(a[0])` got metadata: 3');
  });

  it('neutralises @mentions and issue references', () => {
    const t = sanitizeText('ping @octocat and @github/security about #12');
    expect(t).not.toMatch(/@octocat|@github|#12/);
    expect(t).toContain('@​octocat');
  });

  it('cannot open a code block', () => {
    expect(sanitizeText('```suggestion\nrm -rf /\n```')).not.toContain('```');
    expect(sanitizeText('~~~suggestion\nrm -rf /\n~~~')).not.toContain('~~~');
  });

  it('escapes pipes in table cells and flattens newlines', () => {
    expect(sanitizeCell('a | b\nc')).toBe('a \\| b c');
  });
});

describe('code blocks', () => {
  it('use a fence longer than any backtick run inside', () => {
    const b = codeBlock('x ```` y');
    expect(b.startsWith('`````\n')).toBe(true);
    expect(b.endsWith('\n`````')).toBe(true);
  });
  it('suggestion blocks contain only the replacement', () => {
    expect(suggestionBlock('return 1\n')).toBe('```suggestion\nreturn 1\n```');
  });
  it('an empty replacement deletes the lines instead of leaving a blank one', () => {
    expect(suggestionBlock('')).toBe('```suggestion\n```');
  });
});

describe('renderSuggestionBody', () => {
  it('keeps the rationale on one line', () => {
    const body = renderSuggestionBody(
      {
        file: 'a.py',
        startLine: 1,
        endLine: 1,
        rationale: 'x\n\n    y\n# z',
        status: 'unverified',
        placement: 'suggestion',
        unifiedDiff: '',
      },
      'a = 1\n',
    );
    expect(body.split('\n')[0]).toContain('x y # z');
  });
});

describe('marker', () => {
  it('round-trips the head sha', () => {
    const sha = '3d3c42e5aac5ba805825da76410c181273ba90b1';
    expect(markerSha(`${marker(sha)}\nhello\n`)).toBe(sha);
    expect(markerSha(`hello\n${marker(sha)}\n`)).toBeNull(); // quoted, not ours
    expect(markerSha('<!-- other -->')).toBeNull();
  });
});

describe('renderComment', () => {
  const base: CommentInput = {
    repo: 'o/r',
    headSha: 'a'.repeat(40),
    jobName: 'lint',
    stepName: 'Ruff',
    classification: classify('src/a.py:5:8: F401 `os` imported but unused\n'),
    diagnosis: {
      failure_class: 'lint',
      root_cause: 'Unused import. Ask @admin. [click](https://x.example)',
      evidence: [{ file: 'src/a.py', line: 5 }],
      confidence: 0.9,
      class_override_reason: null,
    },
    diagnosisError: null,
    fixes: [
      {
        file: 'src/a.py',
        startLine: 5,
        endLine: 5,
        rationale: 'remove it',
        status: 'verified',
        placement: 'suggestion',
        unifiedDiff: '',
      },
      {
        file: 'src/b.py',
        startLine: 9,
        endLine: 10,
        rationale: 'x | y',
        status: 'unverified',
        placement: 'comment',
        unifiedDiff: '--- a/src/b.py\n+++ b/src/b.py\n@@ -9,2 +9,1 @@\n-a\n-b\n+c',
      },
    ],
    cannotFixReason: null,
    mode: 'suggest',
    reducedLog: 'src/a.py:5:8: F401 ```` sneaky',
    usage: { model: 'm', inputTokens: 1200, outputTokens: 80, costUsd: 0.00123, latencyMs: 2300 },
    version: '0.1.0',
    notes: [],
  };

  it('starts with the sha marker and links evidence at the head sha', () => {
    const body = renderComment(base);
    expect(body.split('\n')[0]).toBe(marker(base.headSha));
    expect(body).toContain(`https://github.com/o/r/blob/${base.headSha}/src/a.py#L5`);
  });

  it('never lets model text ping or link', () => {
    const body = renderComment(base);
    expect(body).not.toContain('@admin');
    expect(body).not.toContain('https://x.example');
  });

  it('shows verified/unverified labels and inlines out-of-diff fixes as diffs', () => {
    const body = renderComment(base);
    expect(body).toContain('✅ verified');
    expect(body).toContain('⚠️ unverified');
    expect(body).toContain('```diff\n--- a/src/b.py');
    expect(body).toContain('x \\| y');
  });

  it('keeps the log inside a fence it cannot break', () => {
    const body = renderComment(base);
    expect(body).toContain('`````\nsrc/a.py:5:8: F401 ```` sneaky\n`````');
  });

  it('reports a failed diagnosis without crashing', () => {
    const body = renderComment({ ...base, diagnosis: null, diagnosisError: 'HTTP 500', fixes: [] });
    expect(body).toContain('diagnosis step failed: HTTP 500');
  });
});
