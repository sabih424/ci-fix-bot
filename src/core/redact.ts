/**
 * Secret redaction. Runs on everything before it is sent to an LLM or posted:
 * logs, code context and model output.
 */

export type SecretKind =
  | 'known_value'
  | 'github_token'
  | 'openai_key'
  | 'anthropic_key'
  | 'aws_access_key'
  | 'slack_token'
  | 'jwt'
  | 'private_key'
  | 'url_credentials'
  | 'assignment'
  | 'bearer'
  | 'high_entropy';

export interface RedactResult {
  text: string;
  /** Count of replacements per kind. */
  counts: Partial<Record<SecretKind, number>>;
  total: number;
}

export interface RedactOptions {
  /** Exact values to remove (action inputs, sensitive env var values). */
  knownSecrets?: readonly string[];
  /** Shannon entropy (bits/char) at or above which a long token is treated as a secret. */
  entropyThreshold?: number;
}

const tag = (kind: SecretKind): string => `[REDACTED:${kind}]`;

// Order matters: specific formats first, so `sk-ant-` is not reported as `sk-`.
const PATTERNS: { kind: SecretKind; re: RegExp; group?: number }[] = [
  {
    kind: 'private_key',
    re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g,
  },
  { kind: 'github_token', re: /\bgithub_pat_[A-Za-z0-9_]{22,}/g },
  { kind: 'github_token', re: /\bgh[pousr]_[A-Za-z0-9]{30,}/g },
  { kind: 'anthropic_key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { kind: 'openai_key', re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g },
  { kind: 'aws_access_key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: 'slack_token', re: /\bxox[abprse]-[A-Za-z0-9-]{10,}/g },
  { kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { kind: 'url_credentials', re: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi },
  { kind: 'bearer', re: /\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/-]{16,}=*/g },
  // Any other case must hold a digit or padding, so that prose is left alone.
  { kind: 'bearer', re: /\b(bearer|basic)\s+(?=[a-z._~+/-]*[0-9=])[a-z0-9._~+/-]{16,}=*/gi },
];

// `password=hunter2`, `API_KEY: "abc"`, `--token xyz`. The value is replaced, the name kept.
// The name parts are bounded: without a limit a long run of letters takes cubic time.
const ASSIGNMENT =
  /(?<![A-Za-z0-9_-])((?:--?)?[A-Za-z0-9_.-]{0,80}(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)[A-Za-z0-9_-]{0,80})(["']?[ \t]*[:=][ \t]*|[ \t]+)(["']?)([^\s"',;)]+)\3/gi;

// Values that are code or placeholders, not secrets.
const NOT_A_VALUE =
  /^(?:\*{3,}|\[REDACTED|None|True|False|null|true|false|undefined|\$\{|\$[A-Z_]|<|os\.|self\.|env\.|secrets\.|process\.|[()[\]{}]|[A-Za-z_][\w.]*[([][\w.*]*[\])}]*$)/;

const TOKEN = /[A-Za-z0-9+_=-]{20,}/g;

export function shannonEntropy(s: string): number {
  const freq = new Map<string, number>();
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * A long token looks random: letters and digits, mixed case, high entropy.
 * Pure hex is never flagged (git SHAs, sha256 digests, UUID parts), nor are
 * identifiers without digits (test names, package names).
 */
export function looksRandom(token: string, threshold: number): boolean {
  if (token.length < 20) return false;
  if (/^[0-9a-f]+$/i.test(token)) return false;
  if (!/[0-9]/.test(token) || !/[a-z]/.test(token) || !/[A-Z]/.test(token)) return false;
  return shannonEntropy(token) >= threshold;
}

export function redact(input: string, options: RedactOptions = {}): RedactResult {
  const counts: Partial<Record<SecretKind, number>> = {};
  const bump = (kind: SecretKind): void => {
    counts[kind] = (counts[kind] ?? 0) + 1;
  };
  let text = input;

  const known = [...new Set(options.knownSecrets ?? [])]
    .filter((s) => s.length >= 4)
    .sort((a, b) => b.length - a.length);
  for (const secret of known) {
    const parts = text.split(secret);
    if (parts.length > 1) {
      for (let i = 1; i < parts.length; i++) bump('known_value');
      text = parts.join(tag('known_value'));
    }
  }

  for (const { kind, re } of PATTERNS) {
    text = text.replace(re, (match: string, prefix?: string) => {
      bump(kind);
      if (kind === 'url_credentials') return `${prefix ?? ''}${tag(kind)}@`;
      if (kind === 'bearer') return `${match.split(/\s+/)[0] ?? ''} ${tag(kind)}`;
      return tag(kind);
    });
  }

  text = text.replace(
    ASSIGNMENT,
    (match: string, name: string, sep: string, quote: string, value: string) => {
      if (value.length < 6 || NOT_A_VALUE.test(value)) return match;
      // A bare space only separates a value for CLI flags (`--token abc`), not prose ("GITHUB_TOKEN Permissions").
      if (!/[:=]/.test(sep) && !name.startsWith('-')) return match;
      // `--token-file path` style flags and words like "tokenize" are not secrets.
      if (/^(?:tokeniz|tokens?_(?:count|budget|estimate))/i.test(name)) return match;
      bump('assignment');
      return `${name}${sep}${quote}${tag('assignment')}${quote}`;
    },
  );

  const threshold = options.entropyThreshold ?? 4.0;
  text = text.replace(TOKEN, (token: string) => {
    if (token.includes('REDACTED')) return token;
    if (!looksRandom(token, threshold)) return token;
    bump('high_entropy');
    return tag('high_entropy');
  });

  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return { text, counts, total };
}
