/**
 * Markdown for the sticky PR comment, the review suggestions and the step
 * summary. Model text is untrusted: it is escaped, links and images are
 * removed and @mentions are neutralised so the bot can never ping anyone.
 */
import type { Classification } from './classify.js';
import type { Diagnosis } from './schema.js';
import type { FailureClass } from './types.js';

export const MARKER_PREFIX = '<!-- ci-fix-bot';
export const marker = (sha: string): string => `${MARKER_PREFIX} sha=${sha} -->`;

/** Head SHA recorded in an existing bot comment, or null if the body is not ours. */
export function markerSha(body: string): string | null {
  const m = /^<!-- ci-fix-bot sha=([0-9a-f]{7,64}) -->/.exec(body);
  return m?.[1] ?? null;
}

const ZWSP = '​';

/** Make untrusted text safe to drop into markdown prose. */
export function sanitizeText(text: string, maxChars = 1200): string {
  let t = text.slice(0, maxChars);
  // Raw HTML, first: removing it can join the parts of a link, or of another tag.
  let before: string;
  do {
    before = t;
    t = t.replace(/<[^>]*>/g, '');
  } while (t !== before);
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ''); // images
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'); // links -> text
  t = t.replace(/\](?=[([:])/g, `]${ZWSP}`); // nested or escaped links, link definitions
  t = t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // Markdown drops a backslash before punctuation, so `https\\://` counts too.
  t = t.replace(
    /(?<![A-Za-z0-9])(?:https?|ftp|file|javascript|data)\\*:[\\/]*[^\s)]*/gi,
    '[link removed]',
  );
  t = t.replace(/(?<![A-Za-z0-9])www\\*\.[^\s)]+/gi, '[link removed]');
  t = t.replace(/@(?=[A-Za-z0-9_-])/g, `@${ZWSP}`); // no mentions
  t = t.replace(/#(?=\d)/g, `#${ZWSP}`); // no issue cross-references
  t = t.replace(/`{3,}/g, '`').replace(/~{3,}/g, '~'); // cannot open a code block
  return t.trim();
}

/** Single-line version for table cells. */
export function sanitizeCell(text: string, maxChars = 300): string {
  return sanitizeText(text.replace(/\s+/g, ' '), maxChars).replace(/\\*\|/g, '\\|');
}

/** A code fence longer than any backtick run inside the content, so it cannot be closed early. */
export function codeBlock(content: string, lang = ''): string {
  const longest = Math.max(0, ...[...content.matchAll(/`+/g)].map((m) => m[0].length));
  const f = '`'.repeat(Math.max(3, longest + 1));
  return `${f}${lang}\n${content}\n${f}`;
}

/** Suggestion block body: code only. */
export function suggestionBlock(replacement: string): string {
  // An empty block deletes the lines; a block holding one empty line would replace them with a blank line.
  if (replacement === '') return '```suggestion\n```';
  return codeBlock(replacement.replace(/\n$/, ''), 'suggestion');
}

const CLASS_LABEL: Record<FailureClass, string> = {
  lint: 'lint',
  format: 'formatting',
  type: 'type check',
  import_dep: 'import / dependency',
  test_assert: 'test',
  other: 'other',
};

export type FixStatus = 'verified' | 'unverified' | 'failed_verification';

export interface RenderedFix {
  file: string;
  startLine: number;
  endLine: number;
  rationale: string;
  status: FixStatus;
  /** Posted as a review suggestion (inside the diff) or as a diff in the comment. */
  placement: 'suggestion' | 'comment';
  unifiedDiff: string;
  verifyNote?: string;
}

export interface RunUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  latencyMs: number;
}

export interface CommentInput {
  repo: string; // owner/name
  headSha: string;
  jobName: string;
  stepName: string | null;
  classification: Classification;
  diagnosis: Diagnosis | null;
  diagnosisError: string | null;
  fixes: RenderedFix[];
  cannotFixReason: string | null;
  mode: 'diagnose' | 'suggest';
  reducedLog: string;
  usage: RunUsage;
  version: string;
  notes: string[];
}

const STATUS_LABEL: Record<FixStatus, string> = {
  verified: '✅ verified',
  unverified: '⚠️ unverified',
  failed_verification: '❌ failed verification (not suggested)',
};

function safePath(p: string): string {
  return /^[A-Za-z0-9_./-]+$/.test(p) ? p : 'unknown';
}

function blobLink(repo: string, sha: string, file: string, line: number): string {
  const f = safePath(file);
  return `[\`${f}:${String(line)}\`](https://github.com/${repo}/blob/${sha}/${f}#L${String(line)})`;
}

export function formatCost(cost: number | null): string {
  if (cost === null) return 'cost unknown';
  return cost < 0.01 ? `$${cost.toFixed(4)}` : `$${cost.toFixed(3)}`;
}

export function renderComment(input: CommentInput): string {
  const c = input.classification;
  const d = input.diagnosis;
  const cls = d?.failure_class ?? c.failureClass;
  const out: string[] = [marker(input.headSha)];
  const where = `\`${sanitizeCell(input.jobName, 80)}\`${input.stepName ? ` › \`${sanitizeCell(input.stepName, 80)}\`` : ''}`;
  out.push(`### 🔧 CI Fix Bot: ${CLASS_LABEL[cls]} failure in ${where}`, '');

  if (d) {
    out.push(`**Root cause:** ${sanitizeText(d.root_cause)}`, '');
    if (d.evidence.length) {
      out.push(
        `**Evidence:** ${d.evidence.map((e) => blobLink(input.repo, input.headSha, e.file, e.line)).join(', ')}`,
        '',
      );
    }
    if (d.failure_class !== c.failureClass) {
      out.push(
        `<sub>Classifier said \`${c.failureClass}\`; the model changed it: ${sanitizeText(d.class_override_reason ?? 'no reason given', 300)}</sub>`,
        '',
      );
    }
    out.push(`<sub>Confidence: ${d.confidence.toFixed(2)}</sub>`, '');
  } else {
    out.push(
      `Detected a **${CLASS_LABEL[c.failureClass]}** failure, but the diagnosis step failed: ${sanitizeText(input.diagnosisError ?? 'unknown error', 300)}`,
      '',
    );
    if (c.locations.length) {
      out.push(
        `**Log points at:** ${c.locations
          .slice(0, 5)
          .map((l) => blobLink(input.repo, input.headSha, l.file, l.line))
          .join(', ')}`,
        '',
      );
    }
  }

  if (input.mode === 'suggest') {
    if (input.fixes.length) {
      out.push('| File | Lines | Status | Rationale |', '|---|---|---|---|');
      for (const f of input.fixes) {
        const lines =
          f.startLine === f.endLine
            ? String(f.startLine)
            : `${String(f.startLine)}–${String(f.endLine)}`;
        const where2 =
          f.placement === 'suggestion' && f.status !== 'failed_verification'
            ? ' (suggestion below)'
            : '';
        out.push(
          `| \`${safePath(f.file)}\` | ${lines} | ${STATUS_LABEL[f.status]}${where2} | ${sanitizeCell(f.rationale)} |`,
        );
      }
      out.push('');
      const inComment = input.fixes.filter(
        (f) => f.placement === 'comment' && f.status !== 'failed_verification',
      );
      if (inComment.length) {
        out.push(
          'These fixes touch lines outside the PR diff, so GitHub cannot show them as suggestions:',
          '',
        );
        for (const f of inComment) out.push(codeBlock(f.unifiedDiff, 'diff'), '');
      }
      const failed = input.fixes.filter((f) => f.status === 'failed_verification' && f.verifyNote);
      for (const f of failed)
        out.push(`<sub>${safePath(f.file)}: ${sanitizeText(f.verifyNote ?? '', 200)}</sub>`, '');
    } else if (input.cannotFixReason) {
      out.push(`**No fix suggested:** ${sanitizeText(input.cannotFixReason, 400)}`, '');
    }
  }

  for (const n of input.notes) out.push(`> ${sanitizeText(n.replace(/\s+/g, ' '), 300)}`, '');

  out.push(
    '<details><summary>Reduced log (secrets redacted)</summary>',
    '',
    codeBlock(input.reducedLog),
    '',
    '</details>',
    '',
  );
  const u = input.usage;
  out.push(
    `<sub>ci-fix-bot ${sanitizeCell(input.version, 20)} · ${sanitizeCell(u.model, 60)} · ${String(u.inputTokens)} in / ${String(u.outputTokens)} out tokens · ${formatCost(u.costUsd)} · ${(u.latencyMs / 1000).toFixed(1)} s · suggestions are never committed automatically</sub>`,
  );
  return out.join('\n');
}

export function renderSuggestionBody(fix: RenderedFix, replacement: string): string {
  return [
    `**CI Fix Bot** · ${STATUS_LABEL[fix.status]} · ${sanitizeText(fix.rationale.replace(/\s+/g, ' '), 300)}`,
    '',
    suggestionBlock(replacement),
  ].join('\n');
}

export function renderStepSummary(input: CommentInput, commentUrl: string | null): string {
  const cls = input.diagnosis?.failure_class ?? input.classification.failureClass;
  const lines = [
    `## CI Fix Bot`,
    `- Failure class: \`${cls}\``,
    `- Job: \`${sanitizeCell(input.jobName, 80)}\``,
    `- Fixes: ${String(input.fixes.length)} (${String(input.fixes.filter((f) => f.status === 'verified').length)} verified)`,
    `- Tokens: ${String(input.usage.inputTokens)} in / ${String(input.usage.outputTokens)} out · ${formatCost(input.usage.costUsd)}`,
  ];
  if (commentUrl) lines.push(`- Comment: ${commentUrl}`);
  return lines.join('\n');
}
