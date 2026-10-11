import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { FAILURE_CLASSES } from '../../src/core/types.js';

export const LOGS = 'fixtures/logs';
const FailureClass = z.enum(FAILURE_CLASSES);
const Location = z.object({ file: z.string().min(1), line: z.number().int().positive() });

export const LocalMeta = z.object({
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

export const GhaMeta = z.object({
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

export const Meta = z.discriminatedUnion('source', [LocalMeta, GhaMeta]);
export type Meta = z.infer<typeof Meta>;

export interface Fixture {
  dir: string;
  id: string;
  log: string;
  meta: Meta;
  /** Absolute checkout roots the tools printed. */
  roots: string[];
}

export function loadFixtures(dir: string): Fixture[] {
  const path = join(LOGS, dir);
  if (!existsSync(path)) return [];
  return readdirSync(path)
    .filter((f) => f.endsWith('.txt'))
    .sort()
    .map((f) => {
      const id = f.slice(0, -'.txt'.length);
      const meta = Meta.parse(JSON.parse(readFileSync(join(path, `${id}.json`), 'utf8')));
      // Local captures ran in /work/<repo>; GitHub runs are handled by toRepoPath itself.
      const roots = meta.source === 'local' ? [`/work/${meta.repo}`] : [];
      return { dir, id, log: readFileSync(join(path, f), 'utf8'), meta, roots };
    });
}

export const localFixtures = loadFixtures('local');
export const ghaFixtures = loadFixtures('gha');
export const allFixtures = [...localFixtures, ...ghaFixtures];
