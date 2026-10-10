import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig, type RawInputs } from '../src/config.js';

const defaults: RawInputs = {
  'github-token': 'ghs_dummy',
  provider: 'openai-compatible',
  model: 'gpt-4o-mini',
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

describe('parseConfig', () => {
  it('parses the action defaults into typed values', () => {
    expect(parseConfig(defaults)).toEqual({
      githubToken: 'ghs_dummy',
      provider: 'openai-compatible',
      model: 'gpt-4o-mini',
      apiKey: '',
      baseUrl: 'https://api.openai.com/v1',
      mode: 'suggest',
      verify: true,
      maxLogChars: 24000,
      maxContextChars: 24000,
      maxFixes: 3,
      allowForkPrs: false,
      pythonVersionFile: '',
    });
  });

  it('accepts local endpoints and anthropic', () => {
    const c = parseConfig({
      ...defaults,
      provider: 'anthropic',
      'base-url': 'http://localhost:11434/v1',
    });
    expect(c.provider).toBe('anthropic');
    expect(c.baseUrl).toBe('http://localhost:11434/v1');
  });

  it.each(['True', 'TRUE', 'true'])('accepts boolean spelling %s', (v) => {
    expect(parseConfig({ ...defaults, 'allow-fork-prs': v }).allowForkPrs).toBe(true);
  });

  it.each([
    ['model', ''],
    ['model', '   '],
    ['github-token', ''],
    ['provider', 'gemini'],
    ['mode', 'push'],
    ['verify', 'yes'],
    ['base-url', 'not a url'],
    ['max-fixes', '0'],
    ['max-fixes', '11'],
    ['max-log-chars', '-5'],
    ['max-context-chars', '12.5'],
  ] as const)('rejects %s=%j', (name, value) => {
    expect(() => parseConfig({ ...defaults, [name]: value })).toThrow(ConfigError);
  });

  it('names the offending input in the error', () => {
    expect(() => parseConfig({ ...defaults, model: '' })).toThrow(/input 'model' is required/);
  });
});
