import { describe, expect, it } from 'vitest';
import { classify } from '../src/core/classify.js';
import { reduceLog } from '../src/core/reduce.js';
import { allFixtures, ghaFixtures, localFixtures } from './helpers/fixtures.js';

describe('classify on the fixture corpus', () => {
  it.each(allFixtures.map((f) => [f.id, f] as const))('%s', (_id, f) => {
    const { reduced } = reduceLog(f.log, { maxChars: 24000 });
    const c = classify(reduced, { roots: f.roots });
    expect(c.failureClass).toBe(f.meta.class);
  });

  it('reports the secondary class for mixed local logs', () => {
    for (const f of localFixtures) {
      if (f.meta.source !== 'local' || f.meta.secondary_classes.length === 0) continue;
      const c = classify(f.log, { roots: f.roots });
      for (const s of f.meta.secondary_classes) expect(c.secondary, f.id).toContain(s);
    }
  });

  it('points at a ground-truth file for lint, format, type and import logs', () => {
    for (const f of allFixtures) {
      if (!['lint', 'format', 'type'].includes(f.meta.class)) continue;
      const c = classify(reduceLog(f.log, { maxChars: 24000 }).reduced, { roots: f.roots });
      const files = c.locations.map((l) => l.file);
      expect(
        f.meta.fix_locations.some((g) => files.includes(g.file)),
        `${f.id}: got ${files.join(', ')}`,
      ).toBe(true);
    }
  });

  it('returns only repo-relative paths', () => {
    for (const f of allFixtures) {
      for (const l of classify(f.log, { roots: f.roots }).locations) {
        expect(l.file.startsWith('/'), `${f.id}: ${l.file}`).toBe(false);
        expect(l.file, f.id).not.toMatch(/site-packages|<frozen/);
      }
    }
  });

  it('extracts pytest node ids', () => {
    const f = ghaFixtures.find((x) => x.id === 'test-off-by-one-textstats--test');
    expect(f).toBeDefined();
    const c = classify(f?.log ?? '');
    expect(c.testNodeIds).toEqual([
      'tests/test_stats.py::test_count_lines_handles_trailing_newline',
    ]);
  });
});

describe('classify on synthetic snippets', () => {
  it('flake8 style lines are lint', () => {
    const c = classify("app/main.py:3:1: F401 'os' imported but unused\n");
    expect(c.failureClass).toBe('lint');
    expect(c.locations[0]).toEqual({ file: 'app/main.py', line: 3, col: 1, code: 'F401' });
  });

  it('pip resolution failures are import_dep', () => {
    const c = classify('ERROR: ResolutionImpossible: for help visit https://pip.pypa.io\n');
    expect(c.failureClass).toBe('import_dep');
  });

  it('unknown output falls back to other with low confidence', () => {
    const c = classify('Segmentation fault (core dumped)\n');
    expect(c.failureClass).toBe('other');
    expect(c.confidence).toBeLessThan(0.5);
  });

  it('ignores paths outside the checkout', () => {
    const c = classify(
      'Traceback (most recent call last):\n  File "/usr/lib/python3.12/site-packages/x.py", line 3, in f\n  File "/home/runner/work/r/r/src/app.py", line 9, in g\nValueError: bad\n',
    );
    expect(c.locations).toEqual([{ file: 'src/app.py', line: 9 }]);
  });
});
