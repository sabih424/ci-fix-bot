import { estimateTokens } from '../core/tokens.js';
import { ANTHROPIC_DEFAULT_BASE, AnthropicClient } from './anthropic.js';
import { costUsd, DEFAULT_PRICES, type PriceTable } from './costs.js';
import { OpenAiCompatibleClient } from './openaiCompatible.js';
import {
  LlmError,
  type CompletionRequest,
  type CompletionResult,
  type FetchLike,
  type LlmClient,
} from './types.js';

export const OPENAI_DEFAULT_BASE = 'https://api.openai.com/v1';

export interface ProviderConfig {
  provider: 'openai-compatible' | 'anthropic';
  model: string;
  apiKey: string;
  baseUrl: string;
}

export function createClient(cfg: ProviderConfig, fetchImpl: FetchLike = fetch): LlmClient {
  if (cfg.provider === 'anthropic') {
    // The action's base-url default is OpenAI's; for Anthropic that means "use the default".
    const base = cfg.baseUrl === OPENAI_DEFAULT_BASE ? ANTHROPIC_DEFAULT_BASE : cfg.baseUrl;
    return new AnthropicClient(cfg.model, base, cfg.apiKey, fetchImpl);
  }
  return new OpenAiCompatibleClient(cfg.model, cfg.baseUrl, cfg.apiKey, fetchImpl);
}

/** True when the configured endpoint needs a key and none was given (e.g. fork PRs, where secrets are withheld). */
export function missingKey(cfg: ProviderConfig): boolean {
  if (cfg.apiKey) return false;
  if (cfg.provider === 'anthropic') return true;
  return /(^|\.)openai\.com$/.test(safeHost(cfg.baseUrl));
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export interface MeterOptions {
  /** Hard cap on input + output tokens across every call in the run. */
  maxRunTokens: number;
  /** Overall wall-clock budget for one call, retries included. */
  timeoutMs: number;
  retries: number;
  backoffMs: (attempt: number) => number;
  prices: PriceTable;
  sleep: (ms: number) => Promise<void>;
}

const DEFAULT_METER: MeterOptions = {
  maxRunTokens: 120_000,
  timeoutMs: 90_000,
  retries: 2,
  backoffMs: (attempt) => 1000 * 3 ** attempt,
  prices: DEFAULT_PRICES,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/**
 * Wraps a client with retries (429/5xx/network), an overall timeout, a
 * per-run token cap and cost accounting. One Meter per action run.
 */
export class Meter {
  inputTokens = 0;
  outputTokens = 0;
  latencyMs = 0;
  calls = 0;
  private readonly opts: MeterOptions;

  constructor(
    readonly client: LlmClient,
    private readonly baseUrl: string,
    opts: Partial<MeterOptions> = {},
  ) {
    this.opts = { ...DEFAULT_METER, ...opts };
  }

  get costUsd(): number | null {
    return costUsd(
      this.client.model,
      this.baseUrl,
      this.inputTokens,
      this.outputTokens,
      this.opts.prices,
    );
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const projected =
      this.inputTokens +
      this.outputTokens +
      estimateTokens(req.system + req.user) +
      (req.maxOutputTokens ?? 2000);
    if (projected > this.opts.maxRunTokens) {
      throw new LlmError(
        `token cap reached: this call would bring the run to ~${String(projected)} tokens (cap ${String(this.opts.maxRunTokens)})`,
        null,
        false,
      );
    }
    const signal = AbortSignal.timeout(this.opts.timeoutMs);
    let lastError: unknown = null;
    for (let attempt = 0; attempt <= this.opts.retries; attempt++) {
      try {
        const result = await this.client.complete(req, signal);
        this.calls++;
        this.inputTokens += result.usage.inputTokens;
        this.outputTokens += result.usage.outputTokens;
        this.latencyMs += result.latencyMs;
        return result;
      } catch (err) {
        lastError = err;
        if (signal.aborted)
          throw new LlmError(
            `LLM call timed out after ${String(this.opts.timeoutMs / 1000)} s`,
            null,
            false,
          );
        const retryable = err instanceof LlmError ? err.retryable : err instanceof TypeError; // fetch network errors are TypeErrors
        if (!retryable || attempt === this.opts.retries) break;
        const wait =
          err instanceof LlmError && err.retryAfterMs !== null
            ? err.retryAfterMs
            : this.opts.backoffMs(attempt);
        await this.opts.sleep(wait);
      }
    }
    if (lastError instanceof Error) throw lastError;
    throw new LlmError('LLM call failed', null, false);
  }
}
