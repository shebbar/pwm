/**
 * USD price per model, in dollars per token (not per million) so callers
 * can multiply directly by a token count without a second conversion step.
 * Source: Anthropic's published per-million-token rates, checked against
 * the live rate card rather than guessed -- same "tested fact in code, not
 * a casual DB/UI field" philosophy as models.ts's max_tokens table. Prices
 * change over time (e.g. introductory rates expiring); these are a
 * snapshot, not a live lookup -- update them here when they change, the
 * same way a new model's max_tokens gets added.
 *
 * Scoped to just what evals.ts needs for its "average cost per question"
 * column (Phase 3). A fuller per-vendor price table (INR conversion, more
 * vendors, admin-visible rate history) is Phase 4 (Observability)
 * territory -- this file is deliberately minimal so that work extends it
 * rather than redoing it.
 */
const MODEL_USD_PER_TOKEN: Record<string, { input: number; output: number }> = {
  "claude-haiku-4-5-20251001": { input: 1.0 / 1_000_000, output: 5.0 / 1_000_000 },
  "claude-sonnet-5": { input: 3.0 / 1_000_000, output: 15.0 / 1_000_000 },
  // Haiku 5.5's published rate is tiered: this (lowest) tier applies up to
  // 100K tokens, rising 5x above that. A single call in this app -- small
  // conversation history, a handful of tool schemas -- is nowhere near
  // that threshold (real test calls during wiring used ~500-1500 input
  // tokens), so the base tier is the realistic number here, not a
  // generically "correct" one. Revisit if that stops being true.
  "claude-haiku-5-5": { input: 0.1 / 1_000_000, output: 0.5 / 1_000_000 },
};

export function estimateCostUsd(
  modelId: string,
  inputTokens: number,
  outputTokens: number
): number {
  const rate = MODEL_USD_PER_TOKEN[modelId];
  if (!rate) {
    throw new Error(
      `No known USD pricing for Anthropic model "${modelId}". ` +
        "Add it to llm/anthropic/pricing.ts (checked against the published rate card) before costing this model's evals."
    );
  }
  return inputTokens * rate.input + outputTokens * rate.output;
}
