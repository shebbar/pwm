import type { ExtractedFdRate } from "./extract.js";

export class FdRateValidationError extends Error {}

// Generous bounds on what a real FD rate could plausibly be -- catches a
// misread number (e.g. the model reading "6.5" as "65") before it ever
// reaches the database, rather than relying solely on the DB's own
// constraints (which only check tenure_end_days >= tenure_start_days and
// band overlap, not whether a number is a plausible interest rate).
const MIN_PLAUSIBLE_RATE_PCT = 2;
const MAX_PLAUSIBLE_RATE_PCT = 12;

function checkPlausibleRate(ratePct: number, label: string): void {
  if (ratePct < MIN_PLAUSIBLE_RATE_PCT || ratePct > MAX_PLAUSIBLE_RATE_PCT) {
    throw new FdRateValidationError(
      `${label} of ${ratePct}% is outside the plausible range (${MIN_PLAUSIBLE_RATE_PCT}-${MAX_PLAUSIBLE_RATE_PCT}%) -- likely a misread, not a real rate.`
    );
  }
}

/** Resolves a specific, recurring pattern in real bank rate cards: a
 *  special single-day promotional rate (e.g. "180 Days") sitting at the
 *  exact start of a broader range (e.g. "6 months to < 1 year") that the
 *  bank's own wording doesn't explicitly carve the special day out of --
 *  unlike most of these cases on the same page, which do (e.g. "2 Year 1
 *  day - 3 Year" already starts the day after its neighboring special
 *  rate). Confirmed on Ujjivan SFB: "180 days" (180-180, 6.00%) and "6
 *  months to < 1 year" (180-364, 5.50%) both literally start on day 180
 *  under the 30/365-day conversion, which the DB's exclusion constraint
 *  (and the overlap check below) would otherwise reject outright.
 *
 *  Rule, applied deterministically rather than left to the LLM to notice
 *  reliably every time: a single-day band always takes precedence over a
 *  same-starting broader band -- shift the broader band's start to the
 *  day after. Only fires on an exact start-day collision with a genuine
 *  single-day band (not two overlapping multi-day ranges, which is a
 *  different, real problem the overlap check below should still catch).
 *  Returns a new array; doesn't mutate the input. */
export function resolveSingleDayCarveouts(rates: ExtractedFdRate[]): ExtractedFdRate[] {
  const singleDayStarts = new Set(
    rates.filter((r) => r.tenure_start_days === r.tenure_end_days).map((r) => r.tenure_start_days)
  );
  return rates.map((rate) => {
    const isSingleDay = rate.tenure_start_days === rate.tenure_end_days;
    if (!isSingleDay && singleDayStarts.has(rate.tenure_start_days)) {
      return { ...rate, tenure_start_days: rate.tenure_start_days + 1 };
    }
    return rate;
  });
}

/** Validates an extraction batch before it's staged as a pending action --
 *  catches a bad extraction with a clear message instead of surfacing a
 *  raw DB constraint violation (or worse, silently accepting a plausible-
 *  looking but wrong number, which no DB constraint can catch). */
export function validateExtractedFdRates(rates: ExtractedFdRate[]): void {
  if (rates.length === 0) {
    throw new FdRateValidationError(
      "No FD rate bands were extracted -- a live FD page should always have at least one tenure band, so this likely means the source page has changed or moved."
    );
  }

  for (const rate of rates) {
    if (rate.tenure_end_days < rate.tenure_start_days) {
      throw new FdRateValidationError(
        `Tenure band ${rate.tenure_start_days}-${rate.tenure_end_days} days has end before start.`
      );
    }
    checkPlausibleRate(rate.rate_pct, `Rate for ${rate.tenure_start_days}-${rate.tenure_end_days} days`);
    if (rate.women_specific_rate_pct !== null) {
      checkPlausibleRate(
        rate.women_specific_rate_pct,
        `Women's rate for ${rate.tenure_start_days}-${rate.tenure_end_days} days`
      );
    }
  }

  // Pairwise overlap check -- the DB's exclusion constraint catches this
  // too, but failing here gives a specific "these two bands overlap"
  // message instead of a generic constraint-violation error, and catches
  // it before any row in the batch is written (not just the first
  // offending insert).
  const sorted = [...rates].sort((a, b) => a.tenure_start_days - b.tenure_start_days);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (curr.tenure_start_days <= prev.tenure_end_days) {
      throw new FdRateValidationError(
        `Extracted bands overlap: ${prev.tenure_start_days}-${prev.tenure_end_days} days and ` +
          `${curr.tenure_start_days}-${curr.tenure_end_days} days.`
      );
    }
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True if ratePct literally appears in text, in any of the decimal forms
 *  a page might have written it in (e.g. 6.5 as "6.5" or "6.50"). Digit-
 *  boundary lookaround so "6.5" doesn't match inside "16.5" or "6.50". */
function numberAppearsInText(value: number, text: string): boolean {
  const forms = new Set([value.toString(), value.toFixed(1), value.toFixed(2)]);
  for (const form of forms) {
    const pattern = new RegExp(`(?<![0-9.])${escapeRegExp(form)}(?!\\d)`);
    if (pattern.test(text)) return true;
  }
  return false;
}

const GROUNDING_WINDOW_CHARS = 200;

/** Catches a real failure mode found in testing: Claude fabricated a full,
 *  individually-plausible, non-overlapping 17-band rate table for a bank
 *  whose fetched page text didn't contain a single one of those numbers
 *  (likely pattern-matching on general FD-rate knowledge rather than
 *  reading the given text) -- the "do not fabricate" instruction in the
 *  prompt alone isn't a reliable guarantee.
 *
 *  First attempt at this check just asked "does rate_pct appear ANYWHERE
 *  on the page" -- too weak in practice: a real page is full of incidental
 *  digit sequences (version strings, hex checksums, phone numbers, ad/
 *  tracking params that change per load) that coincidentally match small
 *  decimals like "4.25" or "7.8" somewhere, independent of whether the
 *  claimed rate is real. Confirmed empirically: the same fabricated
 *  Suryoday rates passed this weaker check on one fetch and failed it on
 *  another fetch of the same page minutes apart.
 *
 *  This version is stricter: it requires tenure_label to appear verbatim
 *  in the source (labels are supposed to be copied exactly, so a label
 *  that isn't even present is itself a red flag), then requires rate_pct
 *  to appear within a small window around *some* occurrence of that label
 *  -- tying the rate to its own claimed tenure, not just to the page as a
 *  whole. Checks every occurrence, not just the first: confirmed on
 *  Muthoot Capital that a short, generic label like "36 Months" can
 *  legitimately appear more than once on a page for unrelated reasons
 *  (its page has a footnote mentioning "...for 36 Months (Annual
 *  scheme)" well before the actual rate table row for that same label) --
 *  anchoring on only the first occurrence produced a false rejection of a
 *  real, correct rate because the real table row happened to be the
 *  *second* occurrence. Deliberately checks only rate_pct, not
 *  women_specific_rate_pct -- that field can be a legitimately *computed*
 *  value (base rate plus a footnote addition, e.g. 7.80 + 0.05 = 7.85),
 *  which has no reason to appear verbatim even when correct. Only
 *  meaningful for text sources -- callers must skip this for PDF content. */
export function checkRatesGroundedInSource(rates: ExtractedFdRate[], sourceText: string): void {
  const normalizedSource = sourceText.replace(/\s+/g, " ");
  for (const rate of rates) {
    const label = rate.tenure_label.replace(/\s+/g, " ").trim();
    if (!label) {
      throw new FdRateValidationError(
        `Tenure label "${rate.tenure_label}" does not appear anywhere in the fetched page text -- likely fabricated rather than read off the page.`
      );
    }

    let foundNearAnyOccurrence = false;
    let searchFrom = 0;
    let anyOccurrence = false;
    for (;;) {
      const labelIndex = normalizedSource.indexOf(label, searchFrom);
      if (labelIndex === -1) break;
      anyOccurrence = true;
      const windowStart = Math.max(0, labelIndex - GROUNDING_WINDOW_CHARS);
      const windowEnd = Math.min(normalizedSource.length, labelIndex + label.length + GROUNDING_WINDOW_CHARS);
      if (numberAppearsInText(rate.rate_pct, normalizedSource.slice(windowStart, windowEnd))) {
        foundNearAnyOccurrence = true;
        break;
      }
      searchFrom = labelIndex + label.length;
    }

    if (!anyOccurrence) {
      throw new FdRateValidationError(
        `Tenure label "${rate.tenure_label}" does not appear anywhere in the fetched page text -- likely fabricated rather than read off the page.`
      );
    }
    if (!foundNearAnyOccurrence) {
      throw new FdRateValidationError(
        `Rate ${rate.rate_pct}% for "${rate.tenure_label}" doesn't appear near any occurrence of that tenure label in the fetched page text -- likely fabricated rather than read off the page.`
      );
    }
  }
}
