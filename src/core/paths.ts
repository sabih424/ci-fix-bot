// Runner checkout roots: /home/runner/work/<repo>/<repo>/ and the container
// workspace. Anything else absolute (site-packages, the interpreter) is not
// part of the repo.
const RUNNER_ROOTS = [/^\/home\/runner\/work\/[^/]+\/[^/]+\//, /^\/github\/workspace\//];

const NOT_REPO = /(?:^|\/)(?:site-packages|dist-packages|\.venv|venv|node_modules)\//;

/**
 * Turn a path printed by a tool into a repo-relative path, or null when it
 * points outside the repo. `roots` are extra absolute checkout roots, e.g. the
 * workspace directory when the log was produced locally.
 */
export function toRepoPath(raw: string, roots: readonly string[] = []): string | null {
  let p = raw.trim().replace(/\\/g, '/');
  if (p.startsWith('<') || p.length === 0) return null;
  const sorted = [...roots]
    .map((r) => r.replace(/\/+$/, '') + '/')
    .sort((a, b) => b.length - a.length);
  for (const root of sorted) {
    if (p.startsWith(root)) {
      p = p.slice(root.length);
      break;
    }
  }
  for (const re of RUNNER_ROOTS) p = p.replace(re, '');
  p = p.replace(/^(?:\.\/)+/, '');
  if (p.startsWith('/') || /^[A-Za-z]:\//.test(p)) return null;
  if (NOT_REPO.test(p)) return null;
  if (p.split('/').some((seg) => seg === '..' || seg === '')) return null;
  return p;
}
