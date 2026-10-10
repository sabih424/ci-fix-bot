import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import { INPUT_NAMES } from '../src/config.js';

const ActionYml = z.object({
  name: z.string(),
  description: z.string(),
  branding: z.object({ icon: z.string(), color: z.string() }),
  inputs: z.record(
    z.string(),
    z.object({
      description: z.string(),
      default: z.string().optional(),
      required: z.boolean().optional(),
    }),
  ),
  outputs: z.record(z.string(), z.object({ description: z.string() })),
  runs: z.object({ using: z.string(), main: z.string() }),
});

const action = ActionYml.parse(parse(readFileSync('action.yml', 'utf8')));

// Defaults from SPEC.md section 4.
const specDefaults: Record<string, string> = {
  'github-token': '${{ github.token }}',
  provider: 'openai-compatible',
  'api-key': '',
  'base-url': 'https://api.openai.com/v1',
  mode: 'suggest',
  verify: 'true',
  'max-log-chars': '24000',
  'max-context-chars': '24000',
  'max-fixes': '3',
  'allow-fork-prs': 'false',
  'python-version-file': '',
};

describe('action.yml', () => {
  it('declares exactly the spec inputs, matching config.ts', () => {
    expect(Object.keys(action.inputs).sort()).toEqual([...INPUT_NAMES].sort());
  });

  it('uses the spec defaults', () => {
    for (const [name, value] of Object.entries(specDefaults)) {
      expect(action.inputs[name]?.default, name).toBe(value);
    }
  });

  it('requires model with no default', () => {
    expect(action.inputs.model).toMatchObject({ required: true });
    expect(action.inputs.model?.default).toBeUndefined();
  });

  it('declares the three outputs', () => {
    expect(Object.keys(action.outputs).sort()).toEqual([
      'comment-url',
      'failure-class',
      'verified-count',
    ]);
  });

  it('runs on node24 from the committed bundle', () => {
    expect(action.runs).toEqual({ using: 'node24', main: 'dist/index.js' });
  });
});
