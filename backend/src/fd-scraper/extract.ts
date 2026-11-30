import Anthropic from "@anthropic-ai/sdk";
// zodOutputFormat requires the zod/v4 API specifically -- this is the one
// file in the backend that imports from "zod/v4" instead of the bare
// "zod" (v3-style) import used everywhere else, since the Anthropic SDK's
// structured-output helper is built against v4's ZodType, not v3's.
import { z } from "zod/v4";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { LLM_API_KEY } from "../config.js";

// Hardcoded, not routed through llm/registry.ts's active-model selection --
// this is a one-shot structured-extraction task (mechanical "read a table,
// emit JSON"), a different shape of work from the chat agent's streaming
// tool-use loop that llm/registry.ts exists to keep vendor-agnostic for.
// Tying it to whatever she's set as the active chat model would be an
// unrelated coupling, and would silently get more expensive if she ever
// switches her chat model to something pricier.
const EXTRACTION_MODEL = "claude-haiku-5-5";

// Deliberately NOT llm/anthropic/models.ts's getMaxTokensForModel(): that
// 1024 figure was tested against the chat agent's per-turn tool-use round
// trip (a small, bounded reply), a different-shaped task from this one.
// Extracting a full FD tenure-band table is bigger -- a real run against
// HDFC's page (16 bands) used 2179 output tokens (1394 of them thinking)
// at an 8192 cap with no truncation; at 1024 it silently truncated
// mid-JSON and failed to parse. 8192 is this task's own tested budget.
const EXTRACTION_MAX_TOKENS = 8192;

const fdRateSchema = z.object({
  tenure_start_days: z.number().int().positive(),
  tenure_end_days: z.number().int().positive(),
  // The tenure bucket's own label text, verbatim from the page (e.g.
  // "7-14 days", "2 Years 1 day to < 2 Year 11 Months") -- not stored in
  // fd_universe (that table only ever has day ranges, including for
  // manually-entered rows that have no such label at all), but carried
  // through the pending-action review payload so the approval UI can show
  // a human-readable duration next to the day range it's about to write,
  // instead of only the day count.
  tenure_label: z.string(),
  rate_pct: z.number(),
  // null when this bank has no separate women's rate for this band --
  // matches fd_universe.women_specific_rate_pct's nullable column.
  women_specific_rate_pct: z.number().nullable(),
});

const fdRatesExtractionSchema = z.object({
  rates: z.array(fdRateSchema),
});

export type ExtractedFdRate = z.infer<typeof fdRateSchema>;

const EXTRACTION_PROMPT = `You are extracting fixed deposit (FD) interest rate data from a bank's FD rates page (as text, or as the original PDF document).

Some banks show multiple payout-frequency variants for the same tenure band -- monthly, quarterly, annual, and maturity/cumulative payout -- usually as tabs or separate columns, with maturity payout being the highest rate. Extract ONLY the maturity/cumulative payout rate for each tenure band. Ignore monthly, quarterly, and annual payout variants entirely -- do not extract them, even if they're the only ones visible in the given text.

For each tenure band, extract:
- tenure_start_days / tenure_end_days: the tenure range in DAYS. If the page states a tenure in months or years, convert using 30 days per month and 365 days per year.
- tenure_label: the tenure bucket exactly as labeled on the page (e.g. "7-14 days", "2 Years 1 day to < 2 Year 11 Months", "5 Years") -- copy the page's own wording, don't reformat or re-derive it from the day count.
- rate_pct: the general/regular maturity-payout rate for that band (resident individuals, non-senior-citizen). Ignore NRI-specific rates and ignore senior-citizen rates entirely -- do not extract them.
- women_specific_rate_pct: the final women's rate for that band, if the page indicates one, as an actual rate value (not a delta/offset). A women's rate can appear two ways -- check the WHOLE page for both, not just the main table:
  1. An explicit separate rate/column for women depositors -- use that rate directly.
  2. A flat addition mentioned only in a footnote or disclaimer elsewhere on the page (e.g. "women depositors get an additional 0.20% over the above rates") -- if so, compute this band's women_specific_rate_pct as rate_pct plus that addition.
  If neither applies, set this to null.

Only extract rows that are genuinely FD tenure/rate data literally present in the given text/document -- never use outside knowledge of what this bank's rates typically are or have been. Do not invent tenure bands that aren't on the page. If you cannot find any FD maturity-payout rate table in the given content, return an empty rates array -- do not guess or fabricate data, even if you believe you know this bank's actual rates from other context.`;

export class FdRateExtractionError extends Error {}

/** Either a page's rendered/fetched text, or a PDF source's raw bytes
 *  (e.g. Utkarsh Small Finance Bank, which publishes rates as a PDF, not
 *  an HTML page) -- handed to Claude as a native document block rather
 *  than building a separate PDF-text-extraction pipeline. */
export type FdRateExtractionInput = { kind: "text"; text: string } | { kind: "pdf"; data: Buffer };

/** Reads a bank's FD rates source (page text or a PDF document) and
 *  returns structured tenure-band rates. Returns an empty array if the
 *  source genuinely has no rate table -- the caller treats that as a
 *  signal the source URL may be broken, not as "this bank just has no
 *  rates today" (a live FD source should never actually have zero tenure
 *  bands). */
export async function extractFdRates(input: FdRateExtractionInput): Promise<ExtractedFdRate[]> {
  if (!LLM_API_KEY) {
    throw new FdRateExtractionError("PORTFOLIO_LLM_API_KEY is not set -- cannot run extraction.");
  }

  const client = new Anthropic({ apiKey: LLM_API_KEY });

  const contentBlock =
    input.kind === "pdf"
      ? ({
          type: "document" as const,
          source: { type: "base64" as const, media_type: "application/pdf" as const, data: input.data.toString("base64") },
        } as const)
      : ({ type: "text" as const, text: input.text } as const);

  let response;
  try {
    response = await client.messages.parse({
      model: EXTRACTION_MODEL,
      max_tokens: EXTRACTION_MAX_TOKENS,
      system: EXTRACTION_PROMPT,
      messages: [{ role: "user", content: [contentBlock] }],
      output_config: { format: zodOutputFormat(fdRatesExtractionSchema) },
    });
  } catch (err) {
    throw new FdRateExtractionError(
      `FD rate extraction call failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (response.stop_reason === "refusal") {
    throw new FdRateExtractionError("Extraction was declined by the model's safety classifier.");
  }
  if (!response.parsed_output) {
    throw new FdRateExtractionError("Model response did not parse against the expected schema.");
  }

  return response.parsed_output.rates;
}
