import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const LOGS = 'fixtures/logs';
const CLASSES = ['lint', 'format', 'type', 'import_dep', 'test_assert', 'other'] as const;
const FailureClass = z.enum(CLASSES);
const Location = z.object({ file: z.string().min(1), line: z.number().int().positive() });

const LocalMeta = z.object({
  id: z.string(),
  source: z.literal('local'),
  repo: z.string(),
  class: FailureClass,
  secondary_classes: z.array(FailureClass),
  description: z.string(),
  commands: z.array(z.string()).min(1),
  exit_codes: z.array(z.number().int().positive()).min(1),
  network: z.boolean(),
  fix_locations: z.array(Location).min(1),
  ground_truth_diff: z.string().startsWith('--- a/'),
  edits: z.array(z.object({ file: z.string(), find: z.string().nullable(), replace: z.string() })),
  tool_versions: z.record(z.string(), z.string()),
});

const GhaMeta = z.object({
  id: z.string(),
  source: z.literal('gha'),
  repo: z.string(),
  mutation_id: z.string(),
  class: FailureClass,
  run_id: z.number().int(),
  job_id: z.number().int(),
  job_name: z.string(),
  failed_step: z.string(),
  head_sha: z.string().regex(/^[0-9a-f]{40}$/),
  fix_locations: z.array(Location).min(1),
  ground_truth_diff: z.string(),
});

const Meta = z.discriminatedUnion('source', [LocalMeta, GhaMeta]);
type Meta = z.infer<typeof Meta>;

interface Fixture {
  dir: string;
  id: string;
  log: string;
  meta: Meta;
}

function loadFixtures(dir: string): Fixture[] {
  const path = join(LOGS, dir);
  if (!existsSync(path)) return [];
  return readdirSync(path)
    .filter((f) => f.endsWith('.txt'))
    .map((f) => {
      const id = f.slice(0, -'.txt'.length);
      const meta = Meta.parse(JSON.parse(readFileSync(join(path, `${id}.json`), 'utf8')));
      return { dir, id, log: readFileSync(join(path, f), 'utf8'), meta };
    });
}

const local = loadFixtures('local');
const gha = loadFixtures('gha');
const all = [...local, ...gha];

// Token shapes from SPEC.md section 6.3. Fixtures must never contain a real secret.
const SECRET_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/,
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

describe('fixture logs', () => {
  it('has at least 30 real failed logs', () => {
    expect(all.length).toBeGreaterThanOrEqual(30);
  });

  it('has at least 8 logs from real GitHub Actions runs', () => {
    expect(gha.length).toBeGreaterThanOrEqual(8);
  });

  it('GitHub Actions logs carry runner log structure', () => {
    for (const f of gha) {
      expect(f.log, f.id).toContain('##[group]');
      expect(f.log, f.id).toContain('##[error]');
    }
  });

  it('covers every failure class with local captures', () => {
    for (const cls of CLASSES) {
      expect(local.filter((f) => f.meta.class === cls).length, cls).toBeGreaterThanOrEqual(
        cls === 'other' ? 3 : 6,
      );
    }
  });

  it('every sidecar id matches its file name and every log is non-empty', () => {
    for (const f of all) {
      expect(f.meta.id, f.id).toBe(f.id);
      expect(f.log.trim().length, f.id).toBeGreaterThan(0);
    }
  });

  it('records a failing exit code for every local command', () => {
    for (const { meta } of local) {
      if (meta.source !== 'local') continue;
      expect(meta.exit_codes.length, meta.id).toBe(meta.commands.length);
    }
  });

  it('contains no machine-specific home paths', () => {
    for (const f of all) {
      for (const m of f.log.matchAll(/(?<![\w./-])\/home\/([^/\s]+)\//g)) {
        expect(m[1], `${f.id}: ${m[0]}`).toBe('runner');
      }
      for (const m of f.log.matchAll(/pytest-of-([^/\s]+)/g)) {
        expect(['ci', 'runner'], `${f.id}: ${m[0]}`).toContain(m[1]);
      }
    }
  });

  it('contains no secret-shaped strings', () => {
    for (const f of all) {
      for (const pattern of SECRET_PATTERNS) {
        expect(pattern.test(f.log), `${f.id} matches ${String(pattern)}`).toBe(false);
      }
    }
  });
});
