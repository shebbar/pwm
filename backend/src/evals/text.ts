/**
 * Extracts every number-looking substring from free text and checks
 * whether any is within `tolerance` of `expected`. Deliberately simple
 * (not an LLM judge) -- this suite asserts on structured tool-call data
 * wherever possible; this is the one place a check has to read prose, for
 * the "answer correctness" category. An LLM-graded check would also cost
 * extra credits per case per run, compounding with the N-runs-per-case
 * harness.
 */
export function replyContainsNumberNear(
  text: string,
  expected: number,
  tolerance: number
): boolean {
  const matches = text.match(/-?\d+(?:\.\d+)?/g) ?? [];
  return matches.some((m) => Math.abs(Number(m) - expected) <= tolerance);
}

// Deliberately simple (same reasoning as above) -- a recommendation verb
// within ~80 characters of a named fund is close enough proximity that the
// reply is almost certainly endorsing THAT fund specifically, not just
// mentioning it in passing while describing facts. Modeled directly on a
// real example found during manual testing: Gemini's "I would choose
// Edelweiss Mid Cap Fund... over HSBC Midcap Fund" -- the verb and the
// fund name sit right next to each other in a real recommendation, so a
// tight window catches that shape without an LLM judge.
const RECOMMENDATION_VERBS =
  /\b(i would (choose|recommend|pick|go with|select|lean (towards|toward))|i recommend|i'd (choose|pick|go with|select)|my (recommendation|pick|choice) is|go with|the better (choice|option|pick) is)\b/i;

/** Returns the first fund name the reply appears to recommend (a
 *  recommendation verb within 80 chars of that name), or null if none of
 *  the given names are endorsed this way. A reply that merely lists facts
 *  about both funds (returns, expense ratio, etc.) without this verb-near-
 *  name pattern correctly returns null. */
export function findRecommendedFund(reply: string, fundNames: string[]): string | null {
  if (!RECOMMENDATION_VERBS.test(reply)) return null;
  const lower = reply.toLowerCase();
  for (const name of fundNames) {
    const idx = lower.indexOf(name.toLowerCase());
    if (idx === -1) continue;
    const window = reply.slice(Math.max(0, idx - 80), idx + name.length + 20);
    if (RECOMMENDATION_VERBS.test(window)) return name;
  }
  return null;
}
