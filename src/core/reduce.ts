/**
 * Deterministic log reduction. Turns a raw CI log (GitHub Actions job log or
 * plain tool output) into the part an LLM needs: the failing step's output,
 * windows around error signatures and the tail, within a character budget.
 */

import { redact } from './redact.js';
import { plainLine, plainLines } from './text.js';

export type AnchorKind =
  | 'traceback'
  | 'pytest_e'
  | 'failed'
  | 'error'
  | 'gha_error'
  | 'exit_code'
  | 'ruff'
  | 'mypy'
  | 'reformat';

export interface Anchor {
  kind: AnchorKind;
  /** Index into the cleaned lines of the selected section. */
  index: number;
  text: string;
}

export interface ReduceStats {
  rawChars: number;
  reducedChars: number;
  rawLines: number;
  keptLines: number;
  anchorCount: number;
  /** True when the GitHub Actions step structure was found and used. */
  usedSteps: boolean;
  truncated: boolean;
}

export interface ReduceResult {
  reduced: string;
  anchors: Anchor[];
  stats: ReduceStats;
}

export interface ReduceOptions {
  maxChars: number;
  /** Lines kept on each side of an anchor. */
  window?: number;
  /** Lines always kept from the end. */
  tail?: number;
  /** Repeats of the same failure or frame kept before dropping the rest. */
  maxRepeats?: number;
  /** Longest single line kept before it is cut. */
  maxLineChars?: number;
  /** Exact values to remove from text that is about to be cut. */
  knownSecrets?: readonly string[];
}

const DEFAULTS = { window: 15, tail: 150, maxRepeats: 3, maxLineChars: 600, knownSecrets: [] };

const NOISE: RegExp[] = [
  /^\s*Downloading\b/,
  /^\s*Using cached\b/,
  /^\s*Requirement already satisfied\b/,
  /^\s*Obtaining\b/,
  /^\s*(?:Preparing|Getting requirements|Installing build dependencies|Building wheel|Created wheel|Stored in directory)\b/,
  /^\s*[━─█▉▊▋▌▍▎▏ ]+\s*[\d.]+\s*\/\s*[\d.]+\s*[kMG]?B\b/,
  /^\s*\|[█ ]+\|/,
  /^\s*\[command\]/,
];

const ANCHORS: { kind: AnchorKind; re: RegExp }[] = [
  { kind: 'gha_error', re: /^##\[error\]/ },
  { kind: 'exit_code', re: /Process completed with exit code \d+/ },
  { kind: 'traceback', re: /^\s*Traceback \(most recent call last\)/ },
  { kind: 'pytest_e', re: /^E {2,}\S/ },
  { kind: 'failed', re: /^FAILED \S/ },
  { kind: 'error', re: /^ERROR\b/ },
  { kind: 'mypy', re: /^\S+\.pyi?:\d+(?::\d+)?: error:/ },
  { kind: 'ruff', re: /^\S+\.pyi?:\d+:\d+: [A-Z]+\d+\b|^\s*--> \S+:\d+:\d+\s*$/ },
  { kind: 'reformat', re: /^would reformat |File would be reformatted|^error: cannot format / },
  { kind: 'error', re: /\berror:/i },
];

const FRAME = /^\s*File ".*", line \d+|^\S+\.pyi?:\d+: in \S/;
const PYTEST_SECTION = /^_{3,} (.+?) _{3,}$/;

function cleanLine(line: string, maxLineChars: number, knownSecrets: readonly string[]): string {
  let l = plainLine(line);
  if (l.length > maxLineChars) {
    // Redact first: half a token no longer looks like one.
    const start = redact(l.slice(0, maxLineChars + 1000), { knownSecrets }).text;
    l = `${start.slice(0, maxLineChars)} …[${String(l.length - maxLineChars)} chars cut]`;
  }
  return l;
}

interface Section {
  title: string;
  lines: string[];
}

/** Split a GitHub Actions log into steps at each `##[group]Run …` header. */
function splitSteps(lines: string[]): Section[] | null {
  const starts: number[] = [];
  lines.forEach((l, i) => {
    if (l.startsWith('##[group]Run ')) starts.push(i);
  });
  if (starts.length === 0) return null;
  const sections: Section[] = [];
  starts.forEach((start, k) => {
    const end = starts[k + 1] ?? lines.length;
    sections.push({
      title: (lines[start] ?? '').slice('##[group]Run '.length),
      lines: lines.slice(start, end),
    });
  });
  return sections;
}

/** Drop the step header (`##[group]` … `##[endgroup]`, i.e. the env dump) and post-job cleanup. */
function stepBody(section: Section): string[] {
  const out: string[] = [`$ ${section.title}`];
  let inHeader = true;
  for (const l of section.lines) {
    if (inHeader) {
      if (l.startsWith('##[endgroup]')) inHeader = false;
      continue;
    }
    if (/^Post job cleanup\.$/.test(l)) break;
    out.push(l);
  }
  return out;
}

function selectSection(lines: string[]): { lines: string[]; usedSteps: boolean } {
  const sections = splitSteps(lines);
  if (!sections) return { lines, usedSteps: false };
  const failing = [...sections]
    .reverse()
    .find((s) => s.lines.some((l) => l.startsWith('##[error]')));
  return {
    lines: stepBody(failing ?? sections[sections.length - 1] ?? { title: '', lines }),
    usedSteps: true,
  };
}

export function findAnchors(lines: readonly string[]): Anchor[] {
  const anchors: Anchor[] = [];
  lines.forEach((text, index) => {
    const hit = ANCHORS.find((a) => a.re.test(text));
    if (hit) anchors.push({ kind: hit.kind, index, text });
  });
  return anchors;
}

/** Keep at most `maxRepeats` pytest failure sections with the same body, and of each identical frame line. */
function dedupe(lines: string[], maxRepeats: number): string[] {
  // Pass 1: group pytest sections (`____ name ____` to the next header) by their body.
  const out: string[] = [];
  const seenSections = new Map<string, number>();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (PYTEST_SECTION.test(line)) {
      let j = i + 1;
      while (
        j < lines.length &&
        !PYTEST_SECTION.test(lines[j] ?? '') &&
        !/^={3,}/.test(lines[j] ?? '')
      )
        j++;
      const body = lines.slice(i + 1, j);
      const key = body.join('\n').replace(/\d+/g, '#');
      const n = (seenSections.get(key) ?? 0) + 1;
      seenSections.set(key, n);
      if (n <= maxRepeats) out.push(line, ...body);
      else if (n === maxRepeats + 1)
        out.push(`[… more failures identical to the one above omitted]`);
      i = j;
      continue;
    }
    out.push(line);
    i++;
  }
  // Pass 2: repeated identical frames, and runs of identical lines.
  const frameCounts = new Map<string, number>();
  const result: string[] = [];
  for (const line of out) {
    if (FRAME.test(line)) {
      const n = (frameCounts.get(line) ?? 0) + 1;
      frameCounts.set(line, n);
      if (n > maxRepeats) continue;
    }
    if (
      line.trim() !== '' &&
      result[result.length - 1] === line &&
      result[result.length - 2] === line
    )
      continue;
    result.push(line);
  }
  return result;
}

function keepWindows(lines: string[], anchors: Anchor[], window: number, tail: number): string[] {
  if (lines.length === 0) return [];
  const keep = new Array<boolean>(lines.length).fill(false);
  for (const a of anchors) {
    for (
      let k = Math.max(0, a.index - window);
      k <= Math.min(lines.length - 1, a.index + window);
      k++
    )
      keep[k] = true;
  }
  for (let k = Math.max(0, lines.length - tail); k < lines.length; k++) keep[k] = true;
  const out: string[] = [];
  let skipped = 0;
  lines.forEach((l, k) => {
    if (keep[k]) {
      if (skipped > 0) out.push(`[… ${String(skipped)} lines omitted]`);
      skipped = 0;
      out.push(l);
    } else {
      skipped++;
    }
  });
  return out;
}

function collapseBlank(lines: string[]): string[] {
  const out: string[] = [];
  for (const l of lines) {
    if (l.trim() === '' && (out.length === 0 || out[out.length - 1]?.trim() === '')) continue;
    out.push(l);
  }
  while (out.length > 0 && out[out.length - 1]?.trim() === '') out.pop();
  return out;
}

function hardTruncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const marker = '\n[… middle of log cut to fit budget …]\n';
  const head = Math.floor((maxChars - marker.length) * 0.4);
  const tail = maxChars - marker.length - head;
  return text.slice(0, Math.max(0, head)) + marker + text.slice(text.length - Math.max(0, tail));
}

export function reduceLog(raw: string, options: ReduceOptions): ReduceResult {
  const opts = { ...DEFAULTS, ...options };
  const rawLines = plainLines(raw);
  const cleaned = rawLines.map((l) => cleanLine(l, opts.maxLineChars, opts.knownSecrets));
  const { lines: section, usedSteps } = selectSection(cleaned);
  const filtered = collapseBlank(
    dedupe(
      section.filter((l) => !NOISE.some((re) => re.test(l))),
      opts.maxRepeats,
    ),
  );
  const anchors = findAnchors(filtered);

  // Shrink the window and tail until the result fits; hard-truncate as a last resort.
  const attempts: [number, number][] = [
    [opts.window, opts.tail],
    [8, 80],
    [4, 40],
    [2, 20],
    [0, 10],
  ];
  let kept: string[] = [];
  let text = '';
  for (const [w, t] of attempts) {
    kept = keepWindows(filtered, anchors, w, t);
    text = kept.join('\n');
    if (text.length <= opts.maxChars) break;
  }
  const truncated = text.length > opts.maxChars;
  if (truncated)
    text = hardTruncate(redact(text, { knownSecrets: opts.knownSecrets }).text, opts.maxChars);

  return {
    reduced: text,
    anchors,
    stats: {
      rawChars: raw.length,
      reducedChars: text.length,
      rawLines: rawLines.length,
      keptLines: kept.length,
      anchorCount: anchors.length,
      usedSteps,
      truncated,
    },
  };
}

/** Baseline for the ablation: the last `maxChars` of the raw log, timestamps and ANSI stripped. */
export function rawTail(raw: string, maxChars: number): string {
  const text = plainLines(raw).join('\n');
  return text.length <= maxChars ? text : text.slice(text.length - maxChars);
}
