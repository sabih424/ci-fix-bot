/**
 * Reduction, classification and redaction stats over the real fixture logs,
 * for METRICS.md. Run: npm run stats
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { classify } from '../src/core/classify.js';
import { redact } from '../src/core/redact.js';
import { reduceLog } from '../src/core/reduce.js';

interface Row {
  id: string;
  source: string;
  cls: string;
  predicted: string;
  raw: number;
  reduced: number;
  redactions: number;
}

const rows: Row[] = [];
for (const dir of ['local', 'gha']) {
  const path = join('fixtures/logs', dir);
  for (const f of readdirSync(path).filter((x) => x.endsWith('.txt'))) {
    const id = f.slice(0, -4);
    const meta = JSON.parse(readFileSync(join(path, `${id}.json`), 'utf8')) as {
      class: string;
      repo: string;
    };
    const log = readFileSync(join(path, f), 'utf8');
    const r = reduceLog(log, { maxChars: 24000 });
    const roots = dir === 'local' ? [`/work/${meta.repo}`] : [];
    rows.push({
      id,
      source: dir,
      cls: meta.class,
      predicted: classify(r.reduced, { roots }).failureClass,
      raw: r.stats.rawChars,
      reduced: r.stats.reducedChars,
      redactions: redact(log).total,
    });
  }
}

const avg = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
for (const source of ['local', 'gha']) {
  const rs = rows.filter((r) => r.source === source);
  const raw = avg(rs.map((r) => r.raw));
  const red = avg(rs.map((r) => r.reduced));
  console.log(
    `${source}: n=${String(rs.length)} raw avg ${raw.toFixed(0)} -> reduced avg ${red.toFixed(0)} chars (${((100 * (red - raw)) / raw).toFixed(1)}%)`,
  );
}
const correct = rows.filter((r) => r.cls === r.predicted).length;
console.log(`classifier: ${String(correct)}/${String(rows.length)} correct`);
for (const r of rows.filter((x) => x.cls !== x.predicted))
  console.log(`  miss ${r.id}: ${r.cls} -> ${r.predicted}`);
console.log(
  `redaction false positives: ${String(rows.filter((r) => r.redactions > 0).length)}/${String(rows.length)} logs`,
);
