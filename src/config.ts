import { z } from 'zod';

export const INPUT_NAMES = [
  'github-token',
  'provider',
  'model',
  'api-key',
  'base-url',
  'mode',
  'verify',
  'max-log-chars',
  'max-context-chars',
  'max-fixes',
  'allow-fork-prs',
  'python-version-file',
] as const;

export type InputName = (typeof INPUT_NAMES)[number];
export type RawInputs = Record<InputName, string>;

// Same accepted spellings as @actions/core getBooleanInput (YAML 1.2 core schema).
const boolInput = z
  .enum(['true', 'True', 'TRUE', 'false', 'False', 'FALSE'])
  .transform((v) => v.toLowerCase() === 'true');

const intInput = (min: number, max: number) =>
  z
    .string()
    .regex(/^\d+$/, 'must be a whole number')
    .transform(Number)
    .pipe(z.number().int().min(min).max(max));

const ConfigSchema = z.object({
  'github-token': z.string().min(1, 'is required'),
  provider: z.enum(['openai-compatible', 'anthropic']),
  model: z.string().trim().min(1, 'is required'),
  'api-key': z.string(),
  'base-url': z.url(),
  mode: z.enum(['diagnose', 'suggest']),
  verify: boolInput,
  'max-log-chars': intInput(1000, 500_000),
  'max-context-chars': intInput(1000, 500_000),
  'max-fixes': intInput(1, 10),
  'allow-fork-prs': boolInput,
  'python-version-file': z.string(),
});

export interface Config {
  githubToken: string;
  provider: 'openai-compatible' | 'anthropic';
  model: string;
  apiKey: string;
  baseUrl: string;
  mode: 'diagnose' | 'suggest';
  verify: boolean;
  maxLogChars: number;
  maxContextChars: number;
  maxFixes: number;
  allowForkPrs: boolean;
  pythonVersionFile: string;
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

/** Parse raw action inputs (as strings, defaults already applied by the runner). */
export function parseConfig(raw: RawInputs): Config {
  const result = ConfigSchema.safeParse(raw);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `input '${i.path.join('.')}' ${i.message}`);
    throw new ConfigError(`Invalid inputs: ${problems.join('; ')}`);
  }
  const c = result.data;
  return {
    githubToken: c['github-token'],
    provider: c.provider,
    model: c.model,
    apiKey: c['api-key'],
    baseUrl: c['base-url'],
    mode: c.mode,
    verify: c.verify,
    maxLogChars: c['max-log-chars'],
    maxContextChars: c['max-context-chars'],
    maxFixes: c['max-fixes'],
    allowForkPrs: c['allow-fork-prs'],
    pythonVersionFile: c['python-version-file'],
  };
}
