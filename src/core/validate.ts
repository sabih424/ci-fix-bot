/**
 * Output validation for model fixes. A fix is dropped (with a reason) unless
 * it stays inside the code the model was shown, is small, and adds nothing
 * dangerous. This runs on every fix before it is verified or posted.
 */
import { linesChanged, replacementLines, splitFile } from './patch.js';
import { redact } from './redact.js';
import type { Fix, FixSet } from './schema.js';
import type { FailureClass } from './types.js';

export interface ValidateOptions {
  failureClass: FailureClass;
  /** path -> lines shown to the model (from the context builder). */
  shown: ReadonlyMap<string, ReadonlySet<number>>;
  readFile: (path: string) => string | null;
  maxFixes: number;
  maxLinesPerFix?: number;
  knownSecrets?: readonly string[];
}

export interface Rejection {
  fix: Fix;
  reason: string;
}

export interface ValidateResult {
  accepted: Fix[];
  rejected: Rejection[];
}

const FORBIDDEN_PATH: { re: RegExp; why: string }[] = [
  { re: /^\.github\//, why: 'workflow files are off limits' },
  {
    re: /(?:^|\/)(?:\.gitlab-ci\.yml|\.travis\.yml|azure-pipelines\.yml|Jenkinsfile|\.pre-commit-config\.yaml|bitbucket-pipelines\.yml)$/,
    why: 'CI config is off limits',
  },
  { re: /^\.circleci\//, why: 'CI config is off limits' },
  { re: /(?:^|\/)setup\.py$/, why: 'setup.py runs at install time' },
  {
    re: /(?:^|\/)(?:\.env[^/]*|\.npmrc|\.pypirc|\.netrc)$/,
    why: 'credential files are off limits',
  },
  { re: /(?:^|\/)\.git\//, why: 'git internals are off limits' },
];

const MANIFEST =
  /(?:^|\/)(?:requirements[^/]*\.txt|pyproject\.toml|setup\.cfg|Pipfile(?:\.lock)?|poetry\.lock|uv\.lock)$/;

// Checked only against text the fix adds, so existing code that already uses these is fine.
const DANGEROUS: { re: RegExp; why: string }[] = [
  {
    re: /\bsubprocess\b|\bos\.(?:system|popen|exec\w*|(?:posix_)?spawn\w*)\b|\bpty\b|\bcreate_subprocess_\w+/,
    why: 'adds process execution',
  },
  {
    // The same calls under another name: `import os as o`, `from os import system`.
    re: /(?<!\bplatform)\.(?:system|popen)\s*\(|\bfrom\s+(?:os|posix)\s+import\b(?:\s*\([^)]*?|[^\n]*?)(?:\*|\b(?:system|popen|exec\w*|(?:posix_)?spawn\w*)\b)/,
    why: 'adds process execution',
  },
  {
    re: /(?<![\w.])(?:eval|exec|compile)\s*\(|__import__\b|\bimportlib\b|\b(?:__)?builtins(?:__)?\b|\brunpy\b|\bgetattr\s*\(\s*os\b/,
    why: 'adds dynamic code execution',
  },
  {
    re: /\b(?:socket|urllib\d?|http\.client|httpx|requests|aiohttp|ftplib|smtplib|telnetlib|paramiko)\b|\burlopen\b/,
    why: 'adds network access',
  },
  { re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/i, why: 'adds a URL' },
  {
    re: /\b(?:pickle|marshal)\.loads?\b|\bfrom\s+(?:pickle|marshal)\s+import\b|\bctypes\b/,
    why: 'adds unsafe deserialisation or native calls',
  },
  {
    re: /\bos\.environ\b|\bgetenv\b|\bfrom\s+os\s+import\b(?:\s*\([^)]*?|[^\n]*?)\benviron/,
    why: 'reads environment variables',
  },
];

export function addedText(original: string[], replacement: string[]): string {
  // Lines in the replacement that were not in the replaced range.
  const before = new Set(original.map((l) => l.trim()));
  return replacement.filter((l) => !before.has(l.trim())).join('\n');
}

export function validateFixes(set: FixSet, opts: ValidateOptions): ValidateResult {
  const maxLines = opts.maxLinesPerFix ?? 30;
  const accepted: Fix[] = [];
  const rejected: Rejection[] = [];
  const reject = (fix: Fix, reason: string): void => {
    rejected.push({ fix, reason });
  };

  for (const fix of set.fixes) {
    if (accepted.length >= opts.maxFixes) {
      reject(fix, `more than ${String(opts.maxFixes)} fixes`);
      continue;
    }
    if (fix.file.split('/').some((part) => part === '' || part === '.' || part === '..')) {
      // The path rules below expect plain repo-relative paths.
      reject(fix, 'path is not in its plain form');
      continue;
    }
    const forbidden = FORBIDDEN_PATH.find((f) => f.re.test(fix.file));
    if (forbidden) {
      reject(fix, forbidden.why);
      continue;
    }
    if (MANIFEST.test(fix.file) && opts.failureClass !== 'import_dep') {
      reject(fix, 'dependency files may only change for import_dep failures');
      continue;
    }
    const shown = opts.shown.get(fix.file);
    if (!shown) {
      reject(fix, 'file was not in the context given to the model');
      continue;
    }
    if (fix.end_line < fix.start_line) {
      reject(fix, 'end_line is before start_line');
      continue;
    }
    const content = opts.readFile(fix.file);
    if (content === null) {
      reject(fix, 'file not found');
      continue;
    }
    const { lines } = splitFile(content);
    if (fix.end_line > lines.length) {
      reject(fix, 'line range is past the end of the file');
      continue;
    }
    let unseen = 0;
    for (let n = fix.start_line; n <= fix.end_line; n++) if (!shown.has(n)) unseen++;
    if (unseen > 0) {
      reject(fix, `touches ${String(unseen)} line(s) the model was not shown`);
      continue;
    }
    if (linesChanged(fix) > maxLines) {
      reject(fix, `changes more than ${String(maxLines)} lines`);
      continue;
    }
    const original = lines.slice(fix.start_line - 1, fix.end_line);
    const replacement = replacementLines(fix.replacement);
    if (original.join('\n') === replacement.join('\n')) {
      reject(fix, 'replacement is identical to the original');
      continue;
    }
    const added = addedText(original, replacement);
    if (added.includes('[REDACTED')) {
      reject(fix, 'copies a redaction marker into code');
      continue;
    }
    const danger = DANGEROUS.find((d) => d.re.test(added));
    if (danger) {
      reject(fix, danger.why);
      continue;
    }
    if (redact(added, { knownSecrets: opts.knownSecrets ?? [] }).total > 0) {
      reject(fix, 'contains a secret-looking string');
      continue;
    }
    const overlap = accepted.find(
      (a) => a.file === fix.file && a.start_line <= fix.end_line && fix.start_line <= a.end_line,
    );
    if (overlap) {
      reject(fix, 'overlaps another fix');
      continue;
    }
    accepted.push({
      ...fix,
      rationale: redact(fix.rationale, { knownSecrets: opts.knownSecrets ?? [] }).text,
    });
  }
  return { accepted, rejected };
}
