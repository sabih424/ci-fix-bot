/**
 * The diagnose → fix → validate → verify pipeline, shared by the Action
 * (src/index.ts) and the offline CLI used by the benchmark (src/cli.ts).
 * No GitHub calls here: inputs are a raw log, a file reader and the PR's
 * changed files.
 */
import { classify, type Classification } from './core/classify.js';
import { buildContext, type ChangedFile } from './core/contextBuilder.js';
import { fixDiff } from './core/patch.js';
import { buildDiagnosePrompt, buildFixPrompt, type Prompt, type Snippet } from './core/prompts.js';
import { redact } from './core/redact.js';
import { reduceLog, type ReduceStats } from './core/reduce.js';
import type { FixStatus, RenderedFix } from './core/render.js';
import {
  Diagnosis,
  diagnosisJsonSchema,
  FixSet,
  fixSetJsonSchema,
  parseModelJson,
  type Diagnosis as DiagnosisT,
  type Fix,
} from './core/schema.js';
import type { Rejection } from './core/validate.js';
import { validateFixes } from './core/validate.js';
import type { Meter } from './llm/index.js';
import type { JsonObject } from './llm/types.js';
import type { z } from 'zod';

export interface PipelineInput {
  rawLog: string;
  roots: readonly string[];
  readFile: (path: string) => string | null;
  changed: readonly ChangedFile[];
  meter: Meter;
  mode: 'diagnose' | 'suggest';
  maxLogChars: number;
  maxContextChars: number;
  maxFixes: number;
  knownSecrets: readonly string[];
  /** Ablation switch: send the raw log tail instead of the reduced log. */
  logOverride?: string;
  /** Runs the check with fixes applied; absent = all fixes unverified. */
  verify?: (
    cls: Classification['failureClass'],
    c: Classification,
    fixes: Fix[],
  ) => Promise<{ fix: Fix; status: FixStatus; note: string }[]>;
  /** Whether lines can take a suggestion (inside one PR diff hunk). */
  canSuggest?: (file: string, start: number, end: number) => boolean;
  log?: (msg: string) => void;
}

export interface PipelineResult {
  reduceStats: ReduceStats;
  sentLog: string;
  classification: Classification;
  diagnosis: DiagnosisT | null;
  diagnosisError: string | null;
  classOverride: { from: string; to: string; reason: string } | null;
  fixes: RenderedFix[];
  acceptedFixes: Fix[];
  rejected: Rejection[];
  cannotFixReason: string | null;
  redactions: number;
  contextChars: number;
  timings: { diagnoseMs: number; fixMs: number; verifyMs: number };
}

async function callJson<T>(
  meter: Meter,
  prompt: Prompt,
  schema: z.ZodType<T>,
  name: string,
  jsonSchema: JsonObject,
): Promise<T> {
  const first = await meter.complete({
    ...prompt,
    jsonSchema: { name, schema: jsonSchema },
    maxOutputTokens: 8000,
  });
  let parsed = parseModelJson(schema, first.text);
  if (parsed.ok) return parsed.value;
  // One retry with the validation error.
  const retry = await meter.complete({
    system: prompt.system,
    user: `${prompt.user}\n\nYour previous reply was rejected: ${parsed.error.slice(0, 400)}. Reply with only the corrected JSON object.`,
    jsonSchema: { name, schema: jsonSchema },
    maxOutputTokens: 8000,
  });
  parsed = parseModelJson(schema, retry.text);
  if (parsed.ok) return parsed.value;
  throw new Error(`model output failed validation twice: ${parsed.error.slice(0, 300)}`);
}

function redactSnippets(
  snippets: Snippet[],
  knownSecrets: readonly string[],
): { snippets: Snippet[]; count: number } {
  let count = 0;
  const out = snippets.map((s) => {
    const r = redact(s.text, { knownSecrets });
    count += r.total;
    return { ...s, text: r.text };
  });
  return { snippets: out, count };
}

export async function runPipeline(input: PipelineInput): Promise<PipelineResult> {
  const log = input.log ?? ((): void => undefined);
  const reduced = reduceLog(input.rawLog, {
    maxChars: input.maxLogChars,
    knownSecrets: input.knownSecrets,
  });
  const classification = classify(reduced.reduced, { roots: input.roots });
  const redactedLog = redact(input.logOverride ?? reduced.reduced, {
    knownSecrets: input.knownSecrets,
  });
  const clean = (s: string): string => redact(s, { knownSecrets: input.knownSecrets }).text;
  // What the prompt quotes from the log outside the log block.
  const promptClassification: Classification = {
    ...classification,
    testNodeIds: classification.testNodeIds.map(clean),
    missing: classification.missing.map(clean),
  };
  let redactions = redactedLog.total;
  const sentLog = redactedLog.text;

  const result: PipelineResult = {
    reduceStats: reduced.stats,
    sentLog,
    classification,
    diagnosis: null,
    diagnosisError: null,
    classOverride: null,
    fixes: [],
    acceptedFixes: [],
    rejected: [],
    cannotFixReason: null,
    redactions,
    contextChars: 0,
    timings: { diagnoseMs: 0, fixMs: 0, verifyMs: 0 },
  };

  // Context for diagnosis: anchors, PR hunks, failing tests.
  const ctx1 = buildContext({
    classification,
    changed: input.changed,
    readFile: input.readFile,
    maxChars: input.maxContextChars,
  });
  const red1 = redactSnippets(ctx1.snippets, input.knownSecrets);
  redactions += red1.count;

  let t = Date.now();
  try {
    let d = await callJson(
      input.meter,
      buildDiagnosePrompt({
        classification: promptClassification,
        reducedLog: sentLog,
        snippets: red1.snippets,
      }),
      Diagnosis,
      'diagnosis',
      diagnosisJsonSchema as JsonObject,
    );
    if (d.failure_class !== classification.failureClass) {
      const reason = d.class_override_reason?.trim();
      if (reason) {
        result.classOverride = { from: classification.failureClass, to: d.failure_class, reason };
        log(`class override: ${classification.failureClass} -> ${d.failure_class}: ${reason}`);
      } else {
        log(
          `model changed class to ${d.failure_class} without a reason; keeping ${classification.failureClass}`,
        );
        d = { ...d, failure_class: classification.failureClass };
      }
    }
    // Model output is untrusted too: strip anything secret-shaped before it can be posted.
    result.diagnosis = {
      ...d,
      root_cause: clean(d.root_cause),
      class_override_reason:
        d.class_override_reason === null ? null : clean(d.class_override_reason),
    };
  } catch (err) {
    result.diagnosisError = clean(err instanceof Error ? err.message : String(err));
    log(`diagnosis failed: ${result.diagnosisError}`);
  }
  result.timings.diagnoseMs = Date.now() - t;
  result.redactions = redactions;

  if (input.mode !== 'suggest' || !result.diagnosis) {
    result.contextChars = ctx1.usedChars;
    return result;
  }
  const diagnosis = result.diagnosis;
  const cls = diagnosis.failure_class;

  // Context for the fix also centres on the diagnosis evidence; it defines the edit allow-list.
  const ctx2 = buildContext({
    classification: { ...classification, failureClass: cls },
    extraLocations: diagnosis.evidence,
    changed: input.changed,
    readFile: input.readFile,
    maxChars: input.maxContextChars,
  });
  const red2 = redactSnippets(ctx2.snippets, input.knownSecrets);
  result.redactions += red2.count;
  result.contextChars = ctx2.usedChars;

  t = Date.now();
  let fixSet: z.infer<typeof FixSet>;
  try {
    fixSet = await callJson(
      input.meter,
      buildFixPrompt({
        classification: promptClassification,
        diagnosis,
        reducedLog: sentLog,
        snippets: red2.snippets,
        maxFixes: input.maxFixes,
        maxLinesPerFix: 30,
      }),
      FixSet,
      'fix_set',
      fixSetJsonSchema as JsonObject,
    );
  } catch (err) {
    result.cannotFixReason = clean(
      `fix step failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    result.timings.fixMs = Date.now() - t;
    return result;
  }
  result.timings.fixMs = Date.now() - t;

  const v = validateFixes(fixSet, {
    failureClass: cls,
    shown: ctx2.shown,
    readFile: input.readFile,
    maxFixes: input.maxFixes,
    knownSecrets: input.knownSecrets,
  });
  result.rejected = v.rejected;
  result.acceptedFixes = v.accepted;
  for (const r of v.rejected)
    log(
      `rejected fix ${r.fix.file}:${String(r.fix.start_line)}-${String(r.fix.end_line)}: ${r.reason}`,
    );
  if (v.accepted.length === 0) {
    result.cannotFixReason =
      fixSet.cannot_fix_reason !== null
        ? clean(fixSet.cannot_fix_reason)
        : v.rejected.length
          ? `all proposed fixes were rejected (${v.rejected.map((r) => r.reason).join('; ')})`
          : 'the model proposed no fix';
    return result;
  }

  t = Date.now();
  const outcomes = input.verify
    ? await input.verify(cls, classification, v.accepted)
    : v.accepted.map((fix) => ({
        fix,
        status: 'unverified' as const,
        note: 'verification not run',
      }));
  result.timings.verifyMs = Date.now() - t;

  result.fixes = outcomes.map(({ fix, status, note }) => ({
    file: fix.file,
    startLine: fix.start_line,
    endLine: fix.end_line,
    rationale: fix.rationale,
    status,
    placement: input.canSuggest?.(fix.file, fix.start_line, fix.end_line)
      ? 'suggestion'
      : 'comment',
    unifiedDiff: clean(fixDiff(fix.file, input.readFile(fix.file) ?? '', fix)),
    verifyNote: note,
  }));
  return result;
}
