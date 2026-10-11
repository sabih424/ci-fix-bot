/**
 * Rough token estimate for budgeting before a call. Real usage comes from the
 * provider's response; this only has to be in the right range. Code and logs
 * run about 3.5 characters per token on current BPE tokenizers.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}
