import { assertSafeExternalUrl } from "../url-safety.js";

export class AmfiNavRefreshError extends Error {}

export type AmfiNavRow = { schemeCode: string; nav: number; navDate: string };

const MONTH_MAP: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

function parseAmfiDate(raw: string): string | null {
  const match = raw.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (!match) return null;
  const [, dd, mon, yyyy] = match;
  const mm = MONTH_MAP[mon.toLowerCase()];
  if (!mm) return null;
  return `${yyyy}-${mm}-${dd.padStart(2, "0")}`;
}

/** Parses AMFI's NAVAll.txt feed -- a flat, semicolon-delimited dump of
 *  every registered scheme's latest NAV (one row per scheme, one date
 *  per fetch, not historical -- that's mfapi.in's job, see
 *  mf-scraper/backfill.ts). The real file interleaves data rows with
 *  category headers ("Open Ended Schemes(...)") and AMC name lines that
 *  have no semicolons at all, plus the feed's own column-header row --
 *  a data row is identified by having exactly 8 semicolon-delimited
 *  fields (Scheme Code;ISIN Div Payout/Growth;ISIN Div Reinvestment;
 *  Scheme Name;Plan;Option;Net Asset Value;Date -- confirmed against the
 *  live feed 2026-11-27; Plan/Option are separate fields, not folded
 *  into Scheme Name the way some older docs describe) whose first field
 *  is a plausible numeric scheme code, rather than by tracking section
 *  state, since this app only cares about scheme_codes already in
 *  mf_universe anyway (the caller filters against that catalog, not
 *  this parser). Schemes with no NAV published today (AMFI prints
 *  "N.A." for e.g. suspended schemes -- confirmed real rows with this
 *  value exist) are skipped, not errored -- that's a per-scheme gap,
 *  not a feed-wide problem. */
export function parseAmfiNavAll(text: string): AmfiNavRow[] {
  const rows: AmfiNavRow[] = [];
  for (const line of text.split("\n")) {
    const fields = line.split(";");
    if (fields.length !== 8) continue;
    const schemeCode = fields[0].trim();
    if (!/^\d+$/.test(schemeCode)) continue; // filters the header row + AMC/category lines
    const nav = Number(fields[6].trim());
    if (!Number.isFinite(nav) || nav <= 0) continue; // "N.A." or blank
    const navDate = parseAmfiDate(fields[7].trim());
    if (!navDate) continue;
    rows.push({ schemeCode, nav, navDate });
  }
  if (rows.length === 0) {
    throw new AmfiNavRefreshError(
      "AMFI feed parsed to zero usable rows -- the feed format may have changed."
    );
  }
  return rows;
}

/** Only ever hits source_uri, not alt_uri -- same convention already
 *  established for the FD data sources (alt_uri is stored for a human
 *  to reference/switch to by hand, never auto-tried as a failover by
 *  any fetch code in this app). */
export async function fetchAmfiNavAll(sourceUri: string): Promise<string> {
  await assertSafeExternalUrl(sourceUri);
  let response: Response;
  try {
    response = await fetch(sourceUri);
  } catch (err) {
    throw new AmfiNavRefreshError(
      `Could not reach ${sourceUri}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!response.ok) {
    throw new AmfiNavRefreshError(`AMFI feed returned HTTP ${response.status} from ${sourceUri}.`);
  }
  return response.text();
}
