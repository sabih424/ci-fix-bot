/**
 * Picks the code an LLM sees, in priority order, within a character budget:
 *   1. lines the log points at (±40, merged)
 *   2. lines changed in the PR (hunks ±20)
 *   3. the failing pytest test function
 *   4. signatures of local modules imported by the files above (one hop)
 *   5. dependency manifests, for import_dep failures
 * Every line shown is recorded; fixes may only touch shown lines.
 */
import type { Classification } from './classify.js';
import type { Snippet } from './prompts.js';
import type { Location } from './types.js';

export interface ChangedFile {
  path: string;
  /** New-side line ranges touched by the PR (from the diff hunks). Empty when unknown. */
  hunks: { start: number; end: number }[];
}

export interface ContextInput {
  classification: Classification;
  /** Extra locations to centre on, e.g. the diagnosis evidence. */
  extraLocations?: readonly Location[];
  changed: readonly ChangedFile[];
  /** Returns file contents or null when missing. Paths are repo-relative. */
  readFile: (path: string) => string | null;
  maxChars: number;
  anchorWindow?: number;
  hunkWindow?: number;
}

export interface ContextResult {
  snippets: Snippet[];
  /** path -> line numbers shown to the model (the fix allow-list). */
  shown: Map<string, Set<number>>;
  usedChars: number;
  skipped: string[];
}

const MANIFESTS = [
  'pyproject.toml',
  'requirements.txt',
  'requirements-dev.txt',
  'requirements-test.txt',
  'dev-requirements.txt',
  'setup.cfg',
];
const SIGNATURE =
  /^\s*(?:@[\w.]+(?:\(.*\))?|(?:async\s+)?def\s+\w+|class\s+\w+|[A-Z][A-Z0-9_]*\s*(?::[^=]+)?=)/;

interface Range {
  path: string;
  start: number;
  end: number;
  reason: string;
}

function mergeRanges(ranges: Range[]): Range[] {
  const byPath = new Map<string, Range[]>();
  for (const r of ranges) byPath.set(r.path, [...(byPath.get(r.path) ?? []), r]);
  const out: Range[] = [];
  for (const [, rs] of byPath) {
    rs.sort((a, b) => a.start - b.start);
    let cur: Range | null = null;
    for (const r of rs) {
      if (cur && r.start <= cur.end + 1) {
        cur.end = Math.max(cur.end, r.end);
        if (!cur.reason.includes(r.reason)) cur.reason += `, ${r.reason}`;
      } else {
        if (cur) out.push(cur);
        cur = { ...r };
      }
    }
    if (cur) out.push(cur);
  }
  return out;
}

/** Candidate repo paths for a dotted module name. */
export function modulePaths(mod: string): string[] {
  const rel = mod.replace(/\./g, '/');
  return [`src/${rel}.py`, `${rel}.py`, `src/${rel}/__init__.py`, `${rel}/__init__.py`];
}

/** Local modules imported by a Python file (absolute imports only; relative ones resolved against the file). */
export function importedModules(path: string, content: string): string[] {
  const mods = new Set<string>();
  const pkg = path
    .replace(/^src\//, '')
    .replace(/\/[^/]+$/, '')
    .replace(/\//g, '.');
  for (const line of content.split('\n')) {
    let m = /^\s*from\s+(\.*)([\w.]*)\s+import\s+(.+)$/.exec(line);
    if (m) {
      const dots = m[1]?.length ?? 0;
      const name = m[2] ?? '';
      if (dots > 0) {
        const parts = pkg.split('.');
        const base = parts.slice(0, Math.max(0, parts.length - (dots - 1))).join('.');
        mods.add([base, name].filter(Boolean).join('.'));
      } else if (name) {
        mods.add(name);
      }
      continue;
    }
    m = /^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/.exec(line);
    if (m) for (const name of (m[1] ?? '').split(',')) mods.add(name.trim());
  }
  return [...mods];
}

function testFunctionRange(content: string, nodeId: string): { start: number; end: number } | null {
  const name = nodeId
    .split('::')
    .pop()
    ?.replace(/\[.*\]$/, '');
  if (!name) return null;
  const lines = content.split('\n');
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const def = new RegExp(`^\\s*(?:async\\s+)?def\\s+${literal}\\b`);
  const idx = lines.findIndex((l) => def.test(l));
  if (idx < 0) return null;
  const indent = /^\s*/.exec(lines[idx] ?? '')?.[0].length ?? 0;
  let end = idx + 1;
  while (end < lines.length && end - idx < 60) {
    const l = lines[end] ?? '';
    if (l.trim() !== '' && (/^\s*/.exec(l)?.[0].length ?? 0) <= indent) break;
    end++;
  }
  return { start: idx + 1, end };
}

export function buildContext(input: ContextInput): ContextResult {
  const anchorWindow = input.anchorWindow ?? 40;
  const hunkWindow = input.hunkWindow ?? 20;
  const cache = new Map<string, string[] | null>();
  const lines = (path: string): string[] | null => {
    if (!cache.has(path)) {
      const c = input.readFile(path);
      cache.set(path, c === null ? null : c.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n'));
    }
    return cache.get(path) ?? null;
  };

  const tiers: Range[][] = [[], [], [], [], []];
  const c = input.classification;

  // 1. anchors
  for (const loc of [...(input.extraLocations ?? []), ...c.locations]) {
    const ls = lines(loc.file);
    if (!ls) continue;
    // `black --check` gives no line: show the file head (formatting fixes need the real lines).
    const w = loc.line === 1 && c.failureClass === 'format' ? 120 : anchorWindow;
    tiers[0]?.push({
      path: loc.file,
      start: Math.max(1, loc.line - w),
      end: Math.min(ls.length, loc.line + w),
      reason: 'log',
    });
  }
  // 2. PR hunks
  for (const f of input.changed) {
    const ls = lines(f.path);
    if (!ls || !f.path.endsWith('.py')) continue;
    for (const h of f.hunks) {
      tiers[1]?.push({
        path: f.path,
        start: Math.max(1, h.start - hunkWindow),
        end: Math.min(ls.length, h.end + hunkWindow),
        reason: 'changed in PR',
      });
    }
  }
  // 3. failing tests
  for (const nodeId of c.testNodeIds.slice(0, 3)) {
    const path = nodeId.split('::')[0] ?? '';
    const content = input.readFile(path);
    if (content === null) continue;
    const r = testFunctionRange(content, nodeId);
    if (r) tiers[2]?.push({ path, ...r, reason: 'failing test' });
  }
  // 5. manifests
  if (c.failureClass === 'import_dep') {
    for (const m of MANIFESTS) {
      const ls = lines(m);
      if (ls)
        tiers[4]?.push({
          path: m,
          start: 1,
          end: Math.min(ls.length, 150),
          reason: 'dependency manifest',
        });
    }
  }

  const snippets: Snippet[] = [];
  const shown = new Map<string, Set<number>>();
  const skipped: string[] = [];
  let used = 0;

  const isShown = (path: string, line: number): boolean => shown.get(path)?.has(line) ?? false;
  const markShown = (path: string, nums: number[]): void => {
    const set = shown.get(path) ?? new Set<number>();
    for (const n of nums) set.add(n);
    shown.set(path, set);
  };

  const addRange = (r: Range): void => {
    const ls = lines(r.path);
    if (!ls) return;
    // Skip lines already shown in an earlier tier.
    let start = r.start;
    while (start <= r.end && isShown(r.path, start)) start++;
    let end = r.end;
    while (end >= start && isShown(r.path, end)) end--;
    if (start > end) return;
    let text = ls.slice(start - 1, end).join('\n');
    const overhead = r.path.length + 80;
    if (used + text.length + overhead > input.maxChars) {
      // Trim the range around its middle to what fits.
      const room = input.maxChars - used - overhead;
      if (room < 200) {
        skipped.push(`${r.path}:${String(r.start)}-${String(r.end)}`);
        return;
      }
      const avg = text.length / (end - start + 1);
      const keep = Math.max(1, Math.floor(room / Math.max(avg, 1)));
      const mid = Math.floor((start + end) / 2);
      start = Math.max(start, mid - Math.floor(keep / 2));
      end = Math.min(end, start + keep - 1);
      text = ls.slice(start - 1, end).join('\n');
      while (end > start && used + text.length + overhead > input.maxChars) {
        end--;
        text = ls.slice(start - 1, end).join('\n');
      }
      skipped.push(`${r.path}:${String(r.start)}-${String(r.end)} (trimmed)`);
    }
    snippets.push({ path: r.path, startLine: start, endLine: end, text, reason: r.reason });
    markShown(
      r.path,
      Array.from({ length: end - start + 1 }, (_, i) => start + i),
    );
    used += text.length + overhead;
  };

  for (const tier of [tiers[0], tiers[1], tiers[2]])
    for (const r of mergeRanges(tier ?? [])) addRange(r);

  // 4. one-hop import signatures (read-only context; lines are not added to the allow-list)
  const seen = new Set(snippets.map((s) => s.path));
  for (const path of [...seen]) {
    const content = input.readFile(path);
    if (content === null || !path.endsWith('.py')) continue;
    for (const mod of importedModules(path, content)) {
      const target = modulePaths(mod).find((p) => !seen.has(p) && lines(p) !== null);
      if (!target) continue;
      seen.add(target);
      const ls = lines(target) ?? [];
      const sig = ls
        .map((l, i) => ({ l, n: i + 1 }))
        .filter(({ l }) => SIGNATURE.test(l))
        .slice(0, 40);
      if (sig.length === 0) continue;
      const text = sig.map(({ n, l }) => `${String(n).padStart(5)}: ${l}`).join('\n');
      if (used + text.length + 100 > input.maxChars) {
        skipped.push(`${target} (signatures)`);
        continue;
      }
      // Sparse lines: rendered with their own numbers, start/end span the file.
      snippets.push({
        path: target,
        startLine: sig[0]?.n ?? 1,
        endLine: sig[sig.length - 1]?.n ?? 1,
        text,
        reason: 'signatures of imported module',
        sparse: true,
      });
      used += text.length + 100;
    }
  }

  for (const r of mergeRanges(tiers[4] ?? [])) addRange(r);

  return { snippets, shown, usedChars: used, skipped };
}
