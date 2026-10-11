import { z } from 'zod';
import {
  httpError,
  LlmError,
  providerSchema,
  type CompletionRequest,
  type CompletionResult,
  type FetchLike,
  type LlmClient,
} from './types.js';

export const ANTHROPIC_DEFAULT_BASE = 'https://api.anthropic.com';

const MessagesResponse = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  stop_reason: z.string().nullable().optional(),
  usage: z.object({ input_tokens: z.number(), output_tokens: z.number() }),
});

/**
 * Anthropic Messages API over plain fetch. Uses structured outputs
 * (output_config.format) when available; current models reject assistant
 * prefill and sampling parameters, so neither is sent.
 */
export class AnthropicClient implements LlmClient {
  readonly provider = 'anthropic' as const;
  private structured = true;

  constructor(
    readonly model: string,
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  async complete(req: CompletionRequest, signal: AbortSignal): Promise<CompletionResult> {
    const started = Date.now();
    for (let attempt = 0; attempt < 2; attempt++) {
      const body: Record<string, unknown> = {
        model: this.model,
        max_tokens: req.maxOutputTokens ?? 16000,
        system: req.system,
        messages: [{ role: 'user', content: req.user }],
      };
      if (req.jsonSchema && this.structured) {
        body.output_config = {
          format: { type: 'json_schema', schema: providerSchema(req.jsonSchema.schema) },
        };
      }
      const res = await this.fetchImpl(`${this.baseUrl.replace(/\/+$/, '')}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
        signal,
      });
      if (res.status === 400 && this.structured && req.jsonSchema) {
        const err = await httpError(res, 'anthropic');
        // Older models without structured outputs: fall back to prompt-only JSON.
        if (/output_config|format|schema/i.test(err.message)) {
          this.structured = false;
          continue;
        }
        throw err;
      }
      if (!res.ok) throw await httpError(res, 'anthropic');
      const parsed = MessagesResponse.safeParse(await res.json());
      if (!parsed.success)
        throw new LlmError('anthropic: unexpected response shape', res.status, false);
      if (parsed.data.stop_reason === 'refusal')
        throw new LlmError('anthropic: the model declined the request', res.status, false);
      return {
        text: parsed.data.content
          .filter((b) => b.type === 'text')
          .map((b) => b.text ?? '')
          .join(''),
        usage: {
          inputTokens: parsed.data.usage.input_tokens,
          outputTokens: parsed.data.usage.output_tokens,
        },
        latencyMs: Date.now() - started,
      };
    }
    throw new LlmError('anthropic: request rejected after fallback', 400, false);
  }
}
