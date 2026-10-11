/**
 * USD per 1M tokens [input, output]. Only prices checked against the
 * provider's published list belong here; an unknown model reports cost null
 * instead of a guess. Override or extend with the CI_FIX_BOT_PRICES env var:
 *   CI_FIX_BOT_PRICES='{"gpt-4o-mini": [0.15, 0.6]}'
 */
export type PriceTable = Record<string, readonly [number, number]>;

// Anthropic first-party list prices, checked 2026-10-06.
export const DEFAULT_PRICES: PriceTable = {
  'claude-opus-5-5': [4, 20],
  'claude-sonnet-5-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-opus-5': [5, 25],
  'claude-sonnet-5': [2, 10],
  'claude-haiku-4-5': [1, 5],
};

const LOCAL_HOST =
  /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|host\.docker\.internal|[^.]+)$/;

/** Self-hosted endpoints (Ollama, vLLM on your own runner) cost nothing per token. */
export function isLocalEndpoint(baseUrl: string): boolean {
  try {
    return LOCAL_HOST.test(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

export function parsePriceOverrides(raw: string | undefined): PriceTable {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw) as unknown;
    if (obj === null || typeof obj !== 'object') return {};
    const out: Record<string, readonly [number, number]> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && n >= 0)) {
        out[k] = [v[0] as number, v[1] as number];
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function costUsd(
  model: string,
  baseUrl: string,
  inputTokens: number,
  outputTokens: number,
  prices: PriceTable = DEFAULT_PRICES,
): number | null {
  if (isLocalEndpoint(baseUrl)) return 0;
  const p = prices[model];
  if (!p) return null;
  return (inputTokens * p[0] + outputTokens * p[1]) / 1_000_000;
}
