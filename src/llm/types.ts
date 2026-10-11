export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export interface CompletionRequest {
  system: string;
  user: string;
  /** Ask for schema-constrained JSON when the provider supports it. Output is validated again with zod. */
  jsonSchema?: { name: string; schema: JsonObject };
  maxOutputTokens?: number;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface CompletionResult {
  text: string;
  usage: Usage;
  latencyMs: number;
}

export interface LlmClient {
  readonly provider: 'openai-compatible' | 'anthropic';
  readonly model: string;
  complete(req: CompletionRequest, signal: AbortSignal): Promise<CompletionResult>;
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export class LlmError extends Error {
  override name = 'LlmError';
  constructor(
    message: string,
    readonly status: number | null,
    readonly retryable: boolean,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
  }
}

/** Turn a non-OK response into an LlmError without echoing request data. */
export async function httpError(res: Response, provider: string): Promise<LlmError> {
  let detail: string;
  try {
    detail = (await res.text()).slice(0, 500);
  } catch {
    detail = '';
  }
  const retryable = res.status === 429 || res.status === 408 || res.status >= 500;
  const ra = res.headers.get('retry-after');
  const retryAfterMs =
    ra && /^\d+(?:\.\d+)?$/.test(ra) ? Math.min(30_000, Number(ra) * 1000) : null;
  return new LlmError(
    `${provider} HTTP ${String(res.status)}: ${detail}`,
    res.status,
    retryable,
    retryAfterMs,
  );
}

/**
 * Reduce a JSON Schema to the subset schema-constrained decoders accept:
 * no length/number/pattern constraints and closed objects. zod still
 * enforces the full schema on the parsed result.
 */
export function providerSchema(schema: JsonValue): JsonValue {
  const DROP = new Set([
    '$schema',
    'minLength',
    'maxLength',
    'minimum',
    'maximum',
    'exclusiveMinimum',
    'exclusiveMaximum',
    'pattern',
    'minItems',
    'maxItems',
    'multipleOf',
  ]);
  if (Array.isArray(schema)) return schema.map(providerSchema);
  if (schema === null || typeof schema !== 'object') return schema;
  const out: JsonObject = {};
  for (const [k, v] of Object.entries(schema)) {
    if (DROP.has(k)) continue;
    out[k] = providerSchema(v);
  }
  if (out.type === 'object') out.additionalProperties = false;
  return out;
}
