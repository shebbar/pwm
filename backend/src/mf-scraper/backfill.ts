export class MfBackfillError extends Error {}

export type FetchedNav = { navDate: string; nav: number };

const MFAPI_BASE = "https://api.mfapi.in/mf";

// Sanity bound, not a tight real-world range -- catches a gross parse/
// decimal error (e.g. "123.45" misread as "12345"), not meant to flag
// genuine market volatility. Mutual fund NAVs don't have stock-split-like
// jumps the way individual equities do, and this app only ever tracks
// Growth-plan funds (see F5.2's Direct-plan decision), so there's no
// IDCW ex-dividend NAV drop to account for either -- day-over-day NAV
// moves should be smooth in practice.
const MAX_PLAUSIBLE_DAY_OVER_DAY_CHANGE = 0.5;

/** Fetches a fund's full historical NAV series from mfapi.in -- confirmed
 *  (2026-11-26) to return 5+ years of daily NAVs per scheme, a real pull
 *  returned ~9 years. This is a one-time backfill source, not the
 *  ongoing daily feed (that's mf_data_source's existing AMFI pull) --
 *  mfapi.in is never hit again for a fund once its history exists here.
 *  Scheme codes are the same AMFI identifier mf_universe.scheme_code
 *  already stores (Direct plan only), so no separate id mapping is
 *  needed. No human-approval step, unlike the FD scraper: this is a
 *  deterministic parse of a structured JSON feed, not an LLM extracting
 *  from unstructured content -- the risk category that review exists
 *  for doesn't apply here (see design_considerations.md's F3/F5.2
 *  reasoning). Sanity-checked instead, same spirit as validate.ts. */
export async function fetchHistoricalNavs(schemeCode: string): Promise<FetchedNav[]> {
  let response: Response;
  try {
    response = await fetch(`${MFAPI_BASE}/${schemeCode}`);
  } catch (err) {
    throw new MfBackfillError(
      `Could not reach mfapi.in for scheme ${schemeCode}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!response.ok) {
    throw new MfBackfillError(`mfapi.in returned HTTP ${response.status} for scheme ${schemeCode}.`);
  }

  let body: { data?: { date: string; nav: string }[] };
  try {
    body = await response.json();
  } catch (err) {
    throw new MfBackfillError(
      `mfapi.in returned unparseable JSON for scheme ${schemeCode}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!body.data || body.data.length === 0) {
    throw new MfBackfillError(
      `mfapi.in returned no NAV history for scheme ${schemeCode} -- the scheme code may be wrong or unlisted there.`
    );
  }

  const navs: FetchedNav[] = [];
  for (const { date, nav } of body.data) {
    // mfapi.in's own date format is DD-MM-YYYY, confirmed against a real
    // response -- converted to YYYY-MM-DD for Postgres.
    const [dd, mm, yyyy] = date.split("-");
    const navValue = Number(nav);
    if (!dd || !mm || !yyyy || !Number.isFinite(navValue)) {
      throw new MfBackfillError(`Scheme ${schemeCode}: unparseable NAV row (date="${date}", nav="${nav}").`);
    }
    // A handful of real schemes have a genuine 0.00000 row on mfapi.in
    // (confirmed against scheme 120465: 1 such row out of 3429, an
    // isolated placeholder for "no NAV this date" -- the fund was
    // trading normally on the surrounding dates). Same spirit as AMFI's
    // own "N.A." for a missing day: skip that one date rather than
    // failing the whole fund's backfill over it.
    if (navValue <= 0) continue;
    navs.push({ navDate: `${yyyy}-${mm}-${dd}`, nav: navValue });
  }

  navs.sort((a, b) => a.navDate.localeCompare(b.navDate));
  for (let i = 1; i < navs.length; i++) {
    const change = Math.abs(navs[i].nav - navs[i - 1].nav) / navs[i - 1].nav;
    if (change > MAX_PLAUSIBLE_DAY_OVER_DAY_CHANGE) {
      throw new MfBackfillError(
        `Scheme ${schemeCode}: NAV jumped ${(change * 100).toFixed(0)}% between ${navs[i - 1].navDate} ` +
          `(${navs[i - 1].nav}) and ${navs[i].navDate} (${navs[i].nav}) -- likely a parse error, not real fund behavior.`
      );
    }
  }

  return navs;
}
