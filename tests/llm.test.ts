import { describe, expect, it } from 'vitest';
import { AnthropicClient } from '../src/llm/anthropic.js';
import { costUsd, isLocalEndpoint, parsePriceOverrides } from '../src/llm/costs.js';
import { createClient, Meter, missingKey, OPENAI_DEFAULT_BASE } from '../src/llm/index.js';
import { OpenAiCompatibleClient } from '../src/llm/openaiCompatible.js';
import { LlmError, type FetchLike } from '../src/llm/types.js';

interface Call {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function fakeFetch(responses: (() => Response)[]): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = (url, init) => {
    calls.push({
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(init.body as string) as Record<string, unknown>,
    });
    const next = responses.shift();
    if (!next) return Promise.reject(new Error('no response queued'));
    return Promise.resolve(next());
  };
  return { fetch: fetchImpl, calls };
}

const json =
  (status: number, body: unknown, headers: Record<string, string> = {}): (() => Response) =>
  () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });

const openaiOk = json(200, {
  choices: [{ message: { content: '{"ok":true}' } }],
  usage: { prompt_tokens: 50, completion_tokens: 7 },
});
const anthropicOk = json(200, {
  content: [{ type: 'text', text: '{"ok":true}' }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 40, output_tokens: 9 },
});
const signal = (): AbortSignal => new AbortController().signal;

describe('OpenAiCompatibleClient', () => {
  it('sends chat completions with JSON mode, temperature 0 and bearer auth', async () => {
    const f = fakeFetch([openaiOk]);
    const c = new OpenAiCompatibleClient('gpt-x', 'http://localhost:11434/v1/', 'k-123', f.fetch);
    const r = await c.complete(
      { system: 's', user: 'u', jsonSchema: { name: 'n', schema: {} } },
      signal(),
    );
    expect(f.calls[0]?.url).toBe('http://localhost:11434/v1/chat/completions');
    expect(f.calls[0]?.headers.authorization).toBe('Bearer k-123');
    expect(f.calls[0]?.body).toMatchObject({
      temperature: 0,
      response_format: { type: 'json_object' },
    });
    expect(r).toMatchObject({ text: '{"ok":true}', usage: { inputTokens: 50, outputTokens: 7 } });
  });

  it('omits auth without a key (local servers)', async () => {
    const f = fakeFetch([openaiOk]);
    await new OpenAiCompatibleClient('m', 'http://localhost:8080/v1', '', f.fetch).complete(
      { system: 's', user: 'u' },
      signal(),
    );
    expect(f.calls[0]?.headers.authorization).toBeUndefined();
  });

  it('drops response_format when the server rejects it', async () => {
    const f = fakeFetch([json(400, { error: 'unknown field response_format' }), openaiOk]);
    await new OpenAiCompatibleClient('m', 'http://x/v1', '', f.fetch).complete(
      { system: 's', user: 'u', jsonSchema: { name: 'n', schema: {} } },
      signal(),
    );
    expect(f.calls[1]?.body.response_format).toBeUndefined();
  });

  it('drops temperature when the model rejects it', async () => {
    const f = fakeFetch([
      json(400, { error: { message: "Unsupported parameter: 'temperature'" } }),
      openaiOk,
    ]);
    await new OpenAiCompatibleClient('m', 'http://x/v1', '', f.fetch).complete(
      { system: 's', user: 'u' },
      signal(),
    );
    expect(f.calls[1]?.body.temperature).toBeUndefined();
  });
});

describe('AnthropicClient', () => {
  it('uses the messages API with version header and structured output, no sampling params', async () => {
    const f = fakeFetch([anthropicOk]);
    const c = new AnthropicClient('claude-haiku-5-5', 'https://api.anthropic.com', 'sk-x', f.fetch);
    const r = await c.complete(
      {
        system: 's',
        user: 'u',
        jsonSchema: {
          name: 'n',
          schema: { type: 'object', properties: { a: { type: 'string', maxLength: 3 } } },
        },
      },
      signal(),
    );
    const call = f.calls[0];
    expect(call?.url).toBe('https://api.anthropic.com/v1/messages');
    expect(call?.headers).toMatchObject({ 'x-api-key': 'sk-x', 'anthropic-version': '2023-06-01' });
    expect(call?.body.temperature).toBeUndefined();
    expect(call?.body.output_config).toEqual({
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: { a: { type: 'string' } },
          additionalProperties: false,
        },
      },
    });
    expect(r.usage).toEqual({ inputTokens: 40, outputTokens: 9 });
  });

  it('falls back to prompt-only JSON when structured output is rejected', async () => {
    const f = fakeFetch([
      json(400, { error: { message: 'output_config.format is not supported for this model' } }),
      anthropicOk,
    ]);
    await new AnthropicClient('old', 'https://a', 'k', f.fetch).complete(
      { system: 's', user: 'u', jsonSchema: { name: 'n', schema: {} } },
      signal(),
    );
    expect(f.calls[1]?.body.output_config).toBeUndefined();
  });

  it('turns a refusal into an error', async () => {
    const f = fakeFetch([
      json(200, {
        content: [],
        stop_reason: 'refusal',
        usage: { input_tokens: 1, output_tokens: 0 },
      }),
    ]);
    await expect(
      new AnthropicClient('m', 'https://a', 'k', f.fetch).complete(
        { system: 's', user: 'u' },
        signal(),
      ),
    ).rejects.toThrow(/declined/);
  });
});

describe('createClient and missingKey', () => {
  it('maps the OpenAI default base url to the Anthropic default for anthropic', async () => {
    const f = fakeFetch([anthropicOk]);
    await createClient(
      { provider: 'anthropic', model: 'm', apiKey: 'k', baseUrl: OPENAI_DEFAULT_BASE },
      f.fetch,
    ).complete({ system: 's', user: 'u' }, signal());
    expect(f.calls[0]?.url).toBe('https://api.anthropic.com/v1/messages');
  });

  it('knows when a key is required', () => {
    expect(
      missingKey({
        provider: 'openai-compatible',
        model: 'm',
        apiKey: '',
        baseUrl: OPENAI_DEFAULT_BASE,
      }),
    ).toBe(true);
    expect(
      missingKey({
        provider: 'openai-compatible',
        model: 'm',
        apiKey: '',
        baseUrl: 'http://localhost:11434/v1',
      }),
    ).toBe(false);
    expect(
      missingKey({ provider: 'anthropic', model: 'm', apiKey: '', baseUrl: OPENAI_DEFAULT_BASE }),
    ).toBe(true);
  });
});

describe('Meter', () => {
  const noSleep = { sleep: () => Promise.resolve(), backoffMs: () => 0 };

  it('retries 429 and 5xx, then succeeds and accumulates usage', async () => {
    const f = fakeFetch([json(429, {}, { 'retry-after': '0' }), json(503, {}), openaiOk]);
    const m = new Meter(
      new OpenAiCompatibleClient('m', 'http://localhost/v1', '', f.fetch),
      'http://localhost/v1',
      noSleep,
    );
    await m.complete({ system: 's', user: 'u' });
    expect(f.calls).toHaveLength(3);
    expect(m.inputTokens).toBe(50);
    expect(m.costUsd).toBe(0); // local endpoint
  });

  it('does not retry 401', async () => {
    const f = fakeFetch([json(401, { error: 'bad key' })]);
    const m = new Meter(
      new OpenAiCompatibleClient('m', 'http://x/v1', 'k', f.fetch),
      'http://x/v1',
      noSleep,
    );
    await expect(m.complete({ system: 's', user: 'u' })).rejects.toBeInstanceOf(LlmError);
    expect(f.calls).toHaveLength(1);
  });

  it('enforces the per-run token cap before calling', async () => {
    const f = fakeFetch([openaiOk]);
    const m = new Meter(
      new OpenAiCompatibleClient('m', 'http://x/v1', '', f.fetch),
      'http://x/v1',
      { ...noSleep, maxRunTokens: 100 },
    );
    await expect(m.complete({ system: 'x'.repeat(1000), user: 'u' })).rejects.toThrow(/token cap/);
    expect(f.calls).toHaveLength(0);
  });

  it('times out', async () => {
    const hang: FetchLike = (_u, init) =>
      new Promise((_r, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    const m = new Meter(new OpenAiCompatibleClient('m', 'http://x/v1', '', hang), 'http://x/v1', {
      ...noSleep,
      timeoutMs: 20,
    });
    await expect(m.complete({ system: 's', user: 'u' })).rejects.toThrow(/timed out/);
  });
});

describe('costs', () => {
  it('prices known models, returns null for unknown, 0 for local endpoints', () => {
    expect(
      costUsd('claude-haiku-5-5', 'https://api.anthropic.com', 1_000_000, 1_000_000),
    ).toBeCloseTo(0.6);
    expect(costUsd('mystery', 'https://api.openai.com/v1', 10, 10)).toBeNull();
    expect(costUsd('qwen2.5-coder:7b', 'http://localhost:11434/v1', 10, 10)).toBe(0);
    expect(isLocalEndpoint('http://ollama:11434/v1')).toBe(true);
    expect(isLocalEndpoint('https://api.openai.com/v1')).toBe(false);
  });

  it('parses overrides and ignores junk', () => {
    expect(parsePriceOverrides('{"m": [1, 2], "bad": [1], "neg": [-1, 2]}')).toEqual({ m: [1, 2] });
    expect(parsePriceOverrides('not json')).toEqual({});
  });
});
