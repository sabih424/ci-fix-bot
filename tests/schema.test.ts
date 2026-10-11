import { describe, expect, it } from 'vitest';
import {
  Diagnosis,
  diagnosisJsonSchema,
  extractJsonObject,
  FixSet,
  parseModelJson,
} from '../src/core/schema.js';
import { providerSchema, type JsonValue } from '../src/llm/types.js';

describe('extractJsonObject', () => {
  it('parses bare JSON', () => {
    expect(extractJsonObject('{"a": 1}')).toEqual({ a: 1 });
  });
  it('parses fenced JSON with prose around it', () => {
    expect(extractJsonObject('Sure!\n```json\n{"a": {"b": "}"}}\n```\nDone')).toEqual({
      a: { b: '}' },
    });
  });
  it('handles braces inside strings and escapes', () => {
    expect(extractJsonObject('x {"s": "a \\" } b"} y')).toEqual({ s: 'a " } b' });
  });
  it('returns null when nothing parses', () => {
    expect(extractJsonObject('no json here')).toBeNull();
    expect(extractJsonObject('{"a": }')).toBeNull();
  });
});

describe('Diagnosis and FixSet schemas', () => {
  const good = {
    failure_class: 'lint',
    root_cause: 'x',
    evidence: [{ file: 'src/a.py', line: 3 }],
    confidence: 0.5,
    class_override_reason: null,
  };

  it('accept a valid diagnosis', () => {
    expect(Diagnosis.safeParse(good).success).toBe(true);
  });

  it.each(['/etc/passwd', '../secret.py', 'src/../../x.py', '-rf', 'a b.py', 'src/$(id).py'])(
    'reject evidence path %s',
    (file) => {
      expect(Diagnosis.safeParse({ ...good, evidence: [{ file, line: 1 }] }).success).toBe(false);
    },
  );

  it('rejects unknown classes and out-of-range confidence', () => {
    expect(Diagnosis.safeParse({ ...good, failure_class: 'security' }).success).toBe(false);
    expect(Diagnosis.safeParse({ ...good, confidence: 1.5 }).success).toBe(false);
  });

  it('parseModelJson reports the failing field', () => {
    const r = parseModelJson(FixSet, '{"fixes": [{"file": "a.py"}], "cannot_fix_reason": null}');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/fixes\.0\.start_line/);
  });
});

describe('providerSchema', () => {
  it('drops unsupported constraints and closes objects', () => {
    const s = providerSchema(diagnosisJsonSchema as JsonValue) as Record<string, JsonValue>;
    const text = JSON.stringify(s);
    expect(text).not.toMatch(/maxLength|minLength|minimum|maximum|pattern|maxItems|\$schema/);
    expect(s.additionalProperties).toBe(false);
    expect(text).toContain('"enum"');
  });
});
