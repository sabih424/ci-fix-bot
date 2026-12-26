import { describe, expect, it } from 'vitest';
import { classify } from '../src/core/classify.js';
import { buildContext, importedModules } from '../src/core/contextBuilder.js';
import { canSuggest, parsePatchHunks } from '../src/core/diffmap.js';
import { applyFixes, fixDiff } from '../src/core/patch.js';
import type { Fix, FixSet } from '../src/core/schema.js';
import { validateFixes } from '../src/core/validate.js';
import { workspaceReader } from '../src/files.js';

const REPO = 'fixtures/repos/textstats';
const read = workspaceReader(REPO);

describe('buildContext', () => {
  const c = classify('src/textstats/stats.py:5:8: F401 [*] `os` imported but unused\n');

  it('includes ±40 lines around the anchor and records them as shown', () => {
    const ctx = buildContext({ classification: c, changed: [], readFile: read, maxChars: 24000 });
    const s = ctx.snippets.find((x) => x.path === 'src/textstats/stats.py');
    expect(s?.startLine).toBe(1);
    expect(ctx.shown.get('src/textstats/stats.py')?.has(5)).toBe(true);
  });

  it('adds failing test functions and changed-file hunks', () => {
    const t = classify(
      'FAILED tests/test_stats.py::test_count_lines_handles_trailing_newline - assert 0 == 1\nE   assert 0 == 1\n',
    );
    const ctx = buildContext({
      classification: t,
      changed: [{ path: 'src/textstats/cli.py', hunks: [{ start: 18, end: 19 }] }],
      readFile: read,
      maxChars: 24000,
    });
    expect(ctx.snippets.map((s) => s.reason)).toEqual(
      expect.arrayContaining(['changed in PR', 'failing test']),
    );
    const test = ctx.snippets.find((s) => s.reason === 'failing test');
    expect(test?.text).toContain('def test_count_lines_handles_trailing_newline');
  });

  it.each(['(a+', '(a+)+Z'])('treats the test name %s as text, not a pattern', (name) => {
    const cls = { ...classify(''), testNodeIds: [`tests/t.py::${name}`] };
    const started = Date.now();
    const content = `def ${'a'.repeat(40)}\n`;
    buildContext({ classification: cls, changed: [], readFile: () => content, maxChars: 9999 });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('adds signatures of one-hop local imports as read-only context', () => {
    const t = classify('src/textstats/cli.py:18:5: F841 something\n');
    const ctx = buildContext({ classification: t, changed: [], readFile: read, maxChars: 24000 });
    const sig = ctx.snippets.find((s) => s.sparse && s.path === 'src/textstats/stats.py');
    expect(sig?.text).toContain('def analyze');
    // Signature-only lines are not editable.
    expect(ctx.shown.has('src/textstats/stats.py')).toBe(false);
  });

  it('respects the character budget', () => {
    const ctx = buildContext({ classification: c, changed: [], readFile: read, maxChars: 1000 });
    expect(ctx.usedChars).toBeLessThanOrEqual(1000);
    expect(ctx.skipped.length).toBeGreaterThan(0);
  });

  it('parses absolute and relative imports', () => {
    expect(
      importedModules(
        'src/pkg/a.py',
        'from pkg.b import x\nfrom . import c\nfrom .d import e\nimport os, json\n',
      ),
    ).toEqual(expect.arrayContaining(['pkg.b', 'pkg', 'pkg.d', 'os', 'json']));
  });
});

describe('applyFixes and fixDiff', () => {
  const content = 'a\nb\nc\nd\ne\n';
  const fix: Fix = { file: 'f.py', start_line: 2, end_line: 3, replacement: 'B\n', rationale: 'r' };

  it('replaces whole lines and keeps the trailing newline', () => {
    expect(applyFixes(content, [fix])).toBe('a\nB\nd\ne\n');
  });

  it('deletes lines with an empty replacement', () => {
    expect(applyFixes(content, [{ ...fix, replacement: '' }])).toBe('a\nd\ne\n');
  });

  it('keeps CRLF line endings', () => {
    expect(
      applyFixes('a\r\nb\r\n', [{ ...fix, start_line: 1, end_line: 1, replacement: 'A' }]),
    ).toBe('A\r\nb\r\n');
  });

  it('applies several fixes bottom-up', () => {
    expect(
      applyFixes(content, [
        { ...fix, start_line: 1, end_line: 1, replacement: 'A' },
        { ...fix, start_line: 5, end_line: 5, replacement: 'E' },
      ]),
    ).toBe('A\nb\nc\nd\nE\n');
  });

  it('renders a unified diff', () => {
    expect(fixDiff('f.py', content, fix, 1)).toBe(
      '--- a/f.py\n+++ b/f.py\n@@ -1,4 +1,3 @@\n a\n-b\n-c\n+B\n d',
    );
  });
});

describe('validateFixes', () => {
  const file = 'src/textstats/stats.py';
  const shown = new Map([[file, new Set(Array.from({ length: 45 }, (_, i) => i + 1))]]);
  const opts = { failureClass: 'lint' as const, shown, readFile: read, maxFixes: 3 };
  const fix = (over: Partial<Fix>): Fix => ({
    file,
    start_line: 5,
    end_line: 5,
    replacement: '',
    rationale: 'remove unused import',
    ...over,
  });
  const run = (fixes: Fix[]): ReturnType<typeof validateFixes> =>
    validateFixes({ fixes, cannot_fix_reason: null } satisfies FixSet, opts);

  it.each(['from os import path', 'x = platform.system()', 'model.eval()'])(
    'does not mistake %s for something dangerous',
    (replacement) => {
      expect(run([fix({ replacement })]).rejected).toEqual([]);
    },
  );

  it('accepts a small fix inside the shown lines', () => {
    expect(run([fix({})]).accepted).toHaveLength(1);
  });

  it.each([
    [fix({ file: '.github/workflows/ci.yml' }), /workflow/],
    [fix({ file: 'setup.py' }), /setup\.py/],
    [fix({ file: 'requirements-dev.txt' }), /dependency files/],
    [fix({ file: 'src/textstats/cli.py' }), /not in the context/],
    [fix({ start_line: 50, end_line: 50 }), /not shown/],
    [fix({ start_line: 6, end_line: 5 }), /before start_line/],
    [fix({ start_line: 5, end_line: 5, replacement: 'import subprocess' }), /process execution/],
    [fix({ start_line: 5, end_line: 5, replacement: 'from os import system' }), /process/],
    [
      fix({ start_line: 5, end_line: 5, replacement: 'from os import (path,\n  popen)' }),
      /process/,
    ],
    [fix({ start_line: 5, end_line: 5, replacement: 'import os as o; o.system("x")' }), /process/],
    [
      fix({ start_line: 5, end_line: 5, replacement: 'asyncio.create_subprocess_shell("x")' }),
      /process/,
    ],
    [fix({ start_line: 5, end_line: 5, replacement: 'x = eval(data)' }), /dynamic code/],
    [fix({ start_line: 5, end_line: 5, replacement: 'builtins.exec(data)' }), /dynamic code/],
    [fix({ start_line: 5, end_line: 5, replacement: 'from os import environ' }), /environment/],
    [fix({ file: './.github/workflows/ci.yml' }), /plain form/],
    [fix({ file: 'src//textstats/stats.py' }), /plain form/],
    [fix({ start_line: 5, end_line: 5, replacement: 'import urllib.request' }), /network/],
    [fix({ start_line: 5, end_line: 5, replacement: 'URL = "https://evil.example"' }), /URL/],
    [
      fix({ start_line: 5, end_line: 5, replacement: 'KEY = os.environ["OPENAI_API_KEY"]' }),
      /environment/,
    ],
    [fix({ start_line: 5, end_line: 5, replacement: 'import re' }), /identical/],
    [fix({ start_line: 1, end_line: 31, replacement: '' }), /more than 30 lines/],
    [
      fix({
        start_line: 5,
        end_line: 5,
        replacement: `TOKEN = "${'ghp_' + 'a1B2c3D4'.repeat(5)}"`,
      }),
      /secret/,
    ],
    [
      fix({ start_line: 5, end_line: 5, replacement: 'x = "[REDACTED:assignment]"' }),
      /redaction marker/,
    ],
  ] as const)('rejects %#', (f, reason) => {
    const r = run([f]);
    expect(r.accepted).toHaveLength(0);
    expect(r.rejected[0]?.reason).toMatch(reason);
  });

  it('rejects overlapping fixes and caps the count', () => {
    const r = run([
      fix({}),
      fix({ start_line: 5, end_line: 6, replacement: 'x' }),
      fix({ start_line: 9, end_line: 9, replacement: 'A = 1' }),
      fix({ start_line: 10, end_line: 10, replacement: 'B = 1' }),
      fix({ start_line: 12, end_line: 12, replacement: 'C = 1' }),
    ]);
    expect(r.accepted).toHaveLength(3);
    expect(r.rejected.map((x) => x.reason)).toEqual(['overlaps another fix', 'more than 3 fixes']);
  });

  it('allows dependency edits for import_dep failures', () => {
    const r = validateFixes(
      {
        fixes: [
          {
            file: 'requirements.txt',
            start_line: 1,
            end_line: 1,
            replacement: 'pytest==9.1.1',
            rationale: 'r',
          },
        ],
        cannot_fix_reason: null,
      },
      {
        ...opts,
        failureClass: 'import_dep',
        shown: new Map([['requirements.txt', new Set([1])]]),
        readFile: () => 'pytest==999.0.0\n',
      },
    );
    expect(r.accepted).toHaveLength(1);
  });
});

describe('diff hunk mapping', () => {
  const patch = '@@ -1,3 +1,4 @@\n a\n+b\n c\n d\n@@ -10,2 +11,3 @@\n x\n+y\n z';

  it('parses new-side ranges and added lines', () => {
    expect(parsePatchHunks(patch)).toEqual([
      { start: 1, end: 4, added: [2] },
      { start: 11, end: 13, added: [12] },
    ]);
  });

  it('allows suggestions only inside one hunk', () => {
    const h = parsePatchHunks(patch);
    expect(canSuggest(h, 2, 3)).toBe(true);
    expect(canSuggest(h, 4, 11)).toBe(false);
    expect(canSuggest(h, 20, 20)).toBe(false);
  });

  it('handles missing patches (binary or huge files)', () => {
    expect(parsePatchHunks(undefined)).toEqual([]);
  });
});
