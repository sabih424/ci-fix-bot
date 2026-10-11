/**
 * Apply line-range fixes to file contents and render unified diffs.
 * A fix replaces lines start..end (1-based, inclusive) with `replacement`.
 */
import type { Fix } from './schema.js';

export interface FileText {
  lines: string[];
  eol: '\n' | '\r\n';
  trailingNewline: boolean;
}

export function splitFile(content: string): FileText {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const trailingNewline = content.endsWith('\n');
  const body = trailingNewline ? content.slice(0, content.length - eol.length) : content;
  return { lines: body === '' ? [] : body.split(eol), eol, trailingNewline };
}

export function joinFile(f: FileText): string {
  return f.lines.join(f.eol) + (f.trailingNewline && f.lines.length > 0 ? f.eol : '');
}

export function replacementLines(replacement: string): string[] {
  if (replacement === '') return [];
  const r = replacement.replace(/\r\n/g, '\n');
  return (r.endsWith('\n') ? r.slice(0, -1) : r).split('\n');
}

/** Apply non-overlapping fixes for one file. Fixes are applied bottom-up so line numbers stay valid. */
export function applyFixes(content: string, fixes: readonly Fix[]): string {
  const f = splitFile(content);
  const sorted = [...fixes].sort((a, b) => b.start_line - a.start_line);
  for (const fix of sorted) {
    f.lines.splice(
      fix.start_line - 1,
      fix.end_line - fix.start_line + 1,
      ...replacementLines(fix.replacement),
    );
  }
  return joinFile(f);
}

/** Unified diff for a single fix with `context` lines around it. */
export function fixDiff(path: string, content: string, fix: Fix, context = 3): string {
  const { lines } = splitFile(content);
  const removed = lines.slice(fix.start_line - 1, fix.end_line);
  const added = replacementLines(fix.replacement);
  const preStart = Math.max(1, fix.start_line - context);
  const pre = lines.slice(preStart - 1, fix.start_line - 1);
  const post = lines.slice(fix.end_line, fix.end_line + context);
  const oldCount = pre.length + removed.length + post.length;
  const newCount = pre.length + added.length + post.length;
  const newStart = oldCount === 0 ? 0 : preStart;
  return [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${String(preStart)},${String(oldCount)} +${String(newStart)},${String(newCount)} @@`,
    ...pre.map((l) => ` ${l}`),
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
    ...post.map((l) => ` ${l}`),
  ].join('\n');
}

/** Lines changed by a fix: max of removed and added. */
export function linesChanged(fix: Fix): number {
  return Math.max(fix.end_line - fix.start_line + 1, replacementLines(fix.replacement).length);
}
