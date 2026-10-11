import { z } from 'zod';
import {
  httpError,
  LlmError,
  type CompletionRequest,
  type CompletionResult,
  type FetchLike,
  type LlmClient,
} from './types.js';

const ChatResponse = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable().optional() }),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .min(1),
  usage: z
    .object({ prompt_tokens: z.number().optional(), completion_tokens: z.number().optional() })
    .nullable()
    .optional(),
});

/**
 * Chat Completions over plain fetch. Works with OpenAI and with local servers
 * that speak the same API (Ollama, vLLM, llama.cpp server, LM Studio).
 */
export class OpenAiCompatibleClient implements LlmClient {
  readonly provider = 'openai-compatible' as const;
  // Some servers reject response_format or temperature; after one such 400 we stop sending it.
  private jsonMode = true;
  private sendTemperature = true;

  constructor(
    readonly model: string,
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  async complete(req: CompletionRequest, signal: AbortSignal): Promise<CompletionResult> {
    const started = Date.now();
    for (let attempt = 0; attempt < 3; attempt++) {
      const body: Record<string, unknown> = {
        model: this.model,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.user },
        ],
      };
      if (this.sendTemperature) body.temperature = 0;
      if (req.maxOutputTokens !== undefined) body.max_tokens = req.maxOutputTokens;
      if (req.jsonSchema && this.jsonMode) body.response_format = { type: 'json_object' };

      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
      const res = await this.fetchImpl(`${this.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      });
      if (res.status === 400) {
        const err = await httpError(res, 'openai-compatible');
        if (this.jsonMode && /response_format|json_object/i.test(err.message)) {
          this.jsonMode = false;
          continue;
        }
        if (this.sendTemperature && /temperature/i.test(err.message)) {
          this.sendTemperature = false;
          continue;
        }
        throw err;
      }
      if (!res.ok) throw await httpError(res, 'openai-compatible');
      const parsed = ChatResponse.safeParse(await res.json());
      if (!parsed.success)
        throw new LlmError('openai-compatible: unexpected response shape', res.status, false);
      const choice = parsed.data.choices[0];
      return {
        text: choice?.message.content ?? '',
        usage: {
          inputTokens: parsed.data.usage?.prompt_tokens ?? 0,
          outputTokens: parsed.data.usage?.completion_tokens ?? 0,
        },
        latencyMs: Date.now() - started,
      };
    }
    throw new LlmError(
      'openai-compatible: request rejected after compatibility fallbacks',
      400,
      false,
    );
  }
}
