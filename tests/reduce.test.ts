import { describe, expect, it } from 'vitest';
import { rawTail, reduceLog } from '../src/core/reduce.js';
import { allFixtures, ghaFixtures } from './helpers/fixtures.js';

const BUDGET = { maxChars: 24000 };

describe('reduceLog on GitHub Actions logs', () => {
  it.each(ghaFixtures.map((f) => [f.id, f] as const))(
    '%s keeps the failing step only',
    (_id, f) => {
      const r = reduceLog(f.log, BUDGET);
      expect(r.stats.usedSteps).toBe(true);
      expect(r.reduced.startsWith('$ ')).toBe(true);
      expect(r.reduced).toContain('##[error]Process completed with exit code');
      // Runner setup, env dumps and post-job cleanup are gone.
      expect(r.reduced).not.toContain('Runner Image');
      expect(r.reduced).not.toContain('pythonLocation:');
      expect(r.reduced).not.toContain('Post job cleanup');
      expect(r.reduced).not.toMatch(/^\d{4}-\d{2}-\d{2}T/m);
      expect(r.stats.reducedChars).toBeLessThan(r.stats.rawChars / 3);
    },
  );

  it('keeps the failed command name from the step header', () => {
    const f = ghaFixtures.find((x) => x.id === 'lint-unused-import-textstats--lint');
    expect(reduceLog(f?.log ?? '', BUDGET).reduced.split('\n')[0]).toBe('$ ruff check .');
  });
});

describe('reduceLog on every fixture', () => {
  it('keeps every ground-truth file path that the raw log mentions', () => {
    for (const f of allFixtures) {
      const r = reduceLog(f.log, BUDGET);
      for (const g of f.meta.fix_locations) {
        if (f.log.includes(g.file)) expect(r.reduced, `${f.id}: ${g.file}`).toContain(g.file);
      }
    }
  });

  it('is deterministic', () => {
    for (const f of allFixtures) {
      expect(reduceLog(f.log, BUDGET).reduced).toBe(reduceLog(f.log, BUDGET).reduced);
    }
  });

  it('strips ANSI colour codes', () => {
    const f = allFixtures.find((x) => x.id === 'test-restock-assign-color-inventory');
    const r = reduceLog(f?.log ?? '', BUDGET);
    expect(r.reduced).not.toContain('\u001b');
    expect(r.reduced).toContain(
      'FAILED tests/test_store.py::test_restock - AssertionError: assert 2 == 5',
    );
  });
});

describe('reduceLog budget and dedupe', () => {
  const failure = (n: number): string =>
    [
      `________________________________ test_case_${String(n)} ________________________________`,
      '',
      '    def test_case() -> None:',
      '>       assert compute() == 3',
      'E       AssertionError: assert 2 == 3',
      '',
      'tests/test_x.py:10: AssertionError',
    ].join('\n');

  it('keeps at most 3 identical failures', () => {
    const log = [
      '=== FAILURES ===',
      ...Array.from({ length: 10 }, (_, i) => failure(i)),
      '=== short test summary info ===',
    ].join('\n');
    const r = reduceLog(log, BUDGET);
    expect(r.reduced.match(/AssertionError: assert 2 == 3/g)?.length).toBe(3);
    expect(r.reduced).toContain('more failures identical');
  });

  it('enforces the character budget and keeps the anchors', () => {
    const noise = Array.from(
      { length: 5000 },
      (_, i) => `step ${String(i)}: building module ${'x'.repeat(40)}`,
    );
    const log = [
      ...noise.slice(0, 2500),
      'FAILED tests/test_a.py::test_one - assert 1 == 2',
      ...noise.slice(2500),
    ].join('\n');
    const r = reduceLog(log, { maxChars: 5000 });
    expect(r.reduced.length).toBeLessThanOrEqual(5000);
    expect(r.reduced).toContain('FAILED tests/test_a.py::test_one');
    expect(r.reduced).toContain('lines omitted');
  });

  it('hard-truncates a single huge region as a last resort', () => {
    const log = Array.from(
      { length: 400 },
      (_, i) => `E   line ${String(i)} ${'y'.repeat(300)}`,
    ).join('\n');
    const r = reduceLog(log, { maxChars: 3000 });
    expect(r.reduced.length).toBeLessThanOrEqual(3000);
    expect(r.stats.truncated).toBe(true);
  });

  it('cuts very long lines such as pip version lists', () => {
    const r = reduceLog(
      `ERROR: Could not find a version (from versions: ${'1.0, '.repeat(500)})`,
      BUDGET,
    );
    expect(r.reduced.length).toBeLessThan(700);
    expect(r.reduced).toContain('chars cut');
  });

  it('drops pip download noise', () => {
    const r = reduceLog(
      'Collecting x\n  Downloading x-1.0.whl (10 kB)\nERROR: No matching distribution found for y==9',
      BUDGET,
    );
    expect(r.reduced).not.toContain('Downloading');
    expect(r.reduced).toContain('No matching distribution');
  });
});

describe('rawTail', () => {
  it('returns the last N characters without timestamps', () => {
    const log = '2026-10-10T21:49:38.8423366Z first\n2026-10-10T21:49:38.8423366Z second';
    expect(rawTail(log, 100)).toBe('first\nsecond');
    expect(rawTail(log, 6)).toBe('second');
  });
});
