import type { CompletionRequest, CompletionResult, LlmClient } from '../../src/llm/types.js';

/** Scripted LLM: returns queued replies in order and records every request. */
export class FakeClient implements LlmClient {
  readonly provider = 'openai-compatible' as const;
  readonly requests: CompletionRequest[] = [];
  constructor(
    private readonly replies: (string | Error)[],
    readonly model = 'fake-model',
  ) {}

  complete(req: CompletionRequest): Promise<CompletionResult> {
    this.requests.push(req);
    const next = this.replies.shift();
    if (next === undefined) return Promise.reject(new Error('FakeClient: no reply queued'));
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve({
      text: next,
      usage: { inputTokens: 100, outputTokens: 20 },
      latencyMs: 5,
    });
  }
}

export const diagnosisJson = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    failure_class: 'lint',
    root_cause: 'The os import is unused.',
    evidence: [{ file: 'src/textstats/stats.py', line: 5 }],
    confidence: 0.9,
    class_override_reason: null,
    ...over,
  });

export const fixJson = (fixes: Record<string, unknown>[], cannot: string | null = null): string =>
  JSON.stringify({ fixes, cannot_fix_reason: cannot });
