/**
 * File readers for the context builder. Mode A reads the checked-out
 * workspace; Mode B (and the CLI with no checkout) prefetches through a
 * loader into memory. Both refuse paths outside the repo.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { modulePaths, importedModules } from './core/contextBuilder.js';
import type { Classification } from './core/classify.js';

const MAX_FILE_BYTES = 512 * 1024;
/** Cap on API reads for one job, so a huge PR or log cannot use up the rate limit. */
const MAX_PREFETCH = 300;

export function workspaceReader(root: string): (path: string) => string | null {
  const realRoot = realpathSync(root);
  return (path: string) => {
    if (!/^(?!-)[A-Za-z0-9_./-]+$/.test(path)) return null;
    const full = resolve(realRoot, path);
    if (!existsSync(full)) return null;
    const real = realpathSync(full);
    const rel = relative(realRoot, real);
    if (rel.startsWith('..') || isAbsolute(rel)) return null;
    const st = statSync(real);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
    const text = readFileSync(real, 'utf8');
    return text.includes('\u0000') ? null : text;
  };
}

const MANIFESTS = [
  'pyproject.toml',
  'requirements.txt',
  'requirements-dev.txt',
  'requirements-test.txt',
  'dev-requirements.txt',
  'setup.cfg',
];

/** Paths the context builder may ask for, so a remote reader can fetch them up front. */
export function wantedPaths(
  c: Classification,
  changed: readonly string[],
  extra: readonly string[] = [],
): string[] {
  const paths = new Set<string>([
    ...extra,
    ...c.locations.map((l) => l.file),
    ...changed.filter((p) => p.endsWith('.py')),
  ]);
  for (const id of c.testNodeIds) paths.add(id.split('::')[0] ?? '');
  if (c.failureClass === 'import_dep') for (const m of MANIFESTS) paths.add(m);
  paths.delete('');
  return [...paths];
}

/** In-memory reader filled by an async loader, including one hop of local imports. */
export async function prefetchReader(
  paths: readonly string[],
  load: (path: string) => Promise<string | null>,
): Promise<(path: string) => string | null> {
  const files = new Map<string, string | null>();
  const fetchAll = async (ps: Iterable<string>): Promise<void> => {
    await Promise.all(
      [...ps]
        .filter((p) => !files.has(p) && /^(?!-)[A-Za-z0-9_./-]+$/.test(p))
        .slice(0, Math.max(0, MAX_PREFETCH - files.size))
        .map(async (p) => {
          files.set(p, await load(p));
        }),
    );
  };
  await fetchAll(paths);
  const next = new Set<string>();
  for (const [p, content] of files) {
    if (content === null || !p.endsWith('.py')) continue;
    for (const mod of importedModules(p, content))
      for (const cand of modulePaths(mod)) next.add(cand);
  }
  await fetchAll(next);
  return (path: string) => files.get(path) ?? null;
}
