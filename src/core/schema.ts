import { z } from 'zod';
import { FAILURE_CLASSES } from './types.js';

const RepoPath = z
  .string()
  .min(1)
  .max(300)
  .regex(/^[A-Za-z0-9_./-]+$/, 'must be a plain repo-relative path')
  .refine(
    (p) => !p.startsWith('/') && !p.startsWith('-') && !p.split('/').includes('..'),
    'must stay inside the repo',
  );

export const Evidence = z.object({
  file: RepoPath,
  line: z.number().int().positive(),
});

export const Diagnosis = z.object({
  failure_class: z.enum(FAILURE_CLASSES),
  root_cause: z.string().min(1).max(800),
  evidence: z.array(Evidence).max(10),
  confidence: z.number().min(0).max(1),
  /** Required (non-empty) when failure_class differs from the classifier's class. */
  class_override_reason: z.string().max(400).nullable(),
});
export type Diagnosis = z.infer<typeof Diagnosis>;

export const Fix = z.object({
  file: RepoPath,
  start_line: z.number().int().positive(),
  end_line: z.number().int().positive(),
  replacement: z.string().max(8000),
  rationale: z.string().min(1).max(400),
});
export type Fix = z.infer<typeof Fix>;

export const FixSet = z.object({
  fixes: z.array(Fix).max(10),
  cannot_fix_reason: z.string().max(400).nullable(),
});
export type FixSet = z.infer<typeof FixSet>;

/** JSON Schema sent to providers that support schema-constrained output. */
export const diagnosisJsonSchema = z.toJSONSchema(Diagnosis, { target: 'draft-7' });
export const fixSetJsonSchema = z.toJSONSchema(FixSet, { target: 'draft-7' });

/**
 * Pull the first complete JSON object out of model text: handles code fences
 * and prose around the object. Returns null when none parses.
 */
export function extractJsonObject(text: string): unknown {
  const fenced = /```(?:json)?\s*\n([\s\S]*?)```/.exec(text);
  const candidates = fenced?.[1] !== undefined ? [fenced[1], text] : [text];
  for (const c of candidates) {
    const start = c.indexOf('{');
    if (start < 0) continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < c.length; i++) {
      const ch = c[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(c.slice(start, i + 1)) as unknown;
          } catch {
            break;
          }
        }
      }
    }
  }
  return null;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

export function parseModelJson<T>(schema: z.ZodType<T>, text: string): ParseResult<T> {
  const obj = extractJsonObject(text);
  if (obj === null) return { ok: false, error: 'no JSON object found in the response' };
  const r = schema.safeParse(obj);
  if (!r.success) {
    return {
      ok: false,
      error: r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '),
    };
  }
  return { ok: true, value: r.data };
}
