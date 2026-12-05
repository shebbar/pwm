/**
 * Known Anthropic model IDs this app has been tested against, and the
 * max_tokens budget found safe for each. These are tested facts about a
 * model's behavior (e.g. Sonnet's extended thinking silently exhausted a
 * too-small budget and returned empty replies at 1024 tokens; 4096 fixed
 * it), not an admin preference -- so they live here, not in the llm_models
 * DB catalog, where a casual UI entry could reintroduce that exact bug.
 *
 * The catalog can still reference a model_id that isn't listed here (e.g.
 * someone adds a brand new model via the admin UI) -- that fails loudly
 * when activated, rather than silently guessing a budget. Add an entry
 * here, tested, before activating a new model.
 */
const MODEL_MAX_TOKENS: Record<string, number> = {
  "claude-haiku-4-5-20251001": 1024,
  "claude-sonnet-5": 4096,
  // Haiku 5.5 (released 2026-10-07) defaults to adaptive thinking on, same
  // risk class as the Sonnet bug above -- tested with a real tool-call
  // round trip (system prompt + tools + a what-if question, then a real
  // tool_result) rather than assumed from the 4.5 value: the second turn
  // used 290/1024 tokens (183 of them thinking) and still produced
  // non-empty final text, comfortable headroom, no truncation. That test
  // only covered a single-tool-call turn though -- re-tested 2026-12-04
  // against the MF agent's bigger job (synthesizing 4 tool-call outputs
  // into one reply): 1024 genuinely truncated mid-sentence on 2 separate
  // real runs. 4096 (same value that already fixed the Sonnet case above)
  // completed cleanly in the same real test, ~2079/4096 tokens used --
  // comfortable headroom, not just barely fitting.
  "claude-haiku-5-5": 4096,
};

export function getMaxTokensForModel(modelId: string): number {
  const maxTokens = MODEL_MAX_TOKENS[modelId];
  if (maxTokens === undefined) {
    throw new Error(
      `No known max_tokens default for Anthropic model "${modelId}". ` +
        "Add it to llm/anthropic/models.ts (tested, not guessed) before activating this model."
    );
  }
  return maxTokens;
}
