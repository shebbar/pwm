import { pool } from "./db.js";
import { listMfHoldingsForProfile, type MfHoldingRow } from "./data.js";

/** Invested-value-weighted average of each holding's own
 *  annualized_return_pct (see computeAnnualizedReturnPct, data.ts) --
 *  same "proxy, not a real portfolio XIRR" caveat as everywhere else in
 *  this feature. Holdings missing either value are excluded from both
 *  the numerator and denominator, not treated as 0. */
function weightedAnnualizedReturn(holdings: MfHoldingRow[]): number | null {
  let weightedSum = 0;
  let totalWeight = 0;
  for (const h of holdings) {
    if (h.annualized_return_pct === null || h.invested_value === null) continue;
    const weight = Number(h.invested_value);
    weightedSum += h.annualized_return_pct * weight;
    totalWeight += weight;
  }
  return totalWeight > 0 ? Number((weightedSum / totalWeight).toFixed(2)) : null;
}

function sumInvested(holdings: MfHoldingRow[]): number {
  return holdings.reduce((sum, h) => sum + (h.invested_value !== null ? Number(h.invested_value) : 0), 0);
}

function sumCurrent(holdings: MfHoldingRow[]): number {
  return holdings.reduce((sum, h) => sum + (h.current_value !== null ? Number(h.current_value) : 0), 0);
}

export type CategoryBreakdown = {
  equity_current_value: number;
  fixed_income_current_value: number;
  hybrid_current_value: number;
  total_current_value: number;
  equity_pct: number | null;
  fixed_income_pct: number | null;
  hybrid_pct: number | null;
};

/** By current value, not invested value -- composition of what the
 *  portfolio is worth today, not what was put in (contrast with
 *  analyzeAssetComposition below, which is deliberately by invested
 *  value for the allocation-shift simulation it feeds). All three
 *  categories here, not a 2-bucket equity/fixed_income split -- there's
 *  no simulation downstream of this one that needs hybrid excluded. */
export async function analyzeCategoryBreakdown(profileId: number): Promise<CategoryBreakdown> {
  const holdings = await listMfHoldingsForProfile(profileId);
  const equity_current_value = Number(sumCurrent(holdings.filter((h) => h.category === "equity")).toFixed(2));
  const fixed_income_current_value = Number(
    sumCurrent(holdings.filter((h) => h.category === "fixed_income")).toFixed(2)
  );
  const hybrid_current_value = Number(sumCurrent(holdings.filter((h) => h.category === "hybrid")).toFixed(2));
  const total_current_value = Number(
    (equity_current_value + fixed_income_current_value + hybrid_current_value).toFixed(2)
  );
  const pct = (v: number) => (total_current_value > 0 ? Number(((v / total_current_value) * 100).toFixed(2)) : null);
  return {
    equity_current_value,
    fixed_income_current_value,
    hybrid_current_value,
    total_current_value,
    equity_pct: pct(equity_current_value),
    fixed_income_pct: pct(fixed_income_current_value),
    hybrid_pct: pct(hybrid_current_value),
  };
}

export type DirectVsRegularSummary = {
  direct_count: number;
  regular_count: number;
  total_count: number;
  direct_current_value: number;
  regular_current_value: number;
};

export async function analyzeDirectVsRegular(profileId: number): Promise<DirectVsRegularSummary> {
  const holdings = await listMfHoldingsForProfile(profileId);
  const directHoldings = holdings.filter((h) => h.is_direct);
  const regularHoldings = holdings.filter((h) => !h.is_direct);
  return {
    direct_count: directHoldings.length,
    regular_count: regularHoldings.length,
    total_count: holdings.length,
    direct_current_value: Number(sumCurrent(directHoldings).toFixed(2)),
    regular_current_value: Number(sumCurrent(regularHoldings).toFixed(2)),
  };
}

export type PortfolioReturnSummary = {
  total_invested_value: number;
  total_current_value: number;
  absolute_return_pct: number | null;
  absolute_return_amt: number;
  proxy_annualized_return_pct: number | null;
};

/** Absolute return (current vs. invested, no time dimension) plus the
 *  proxy annualized figure, both rolled up across every holding --
 *  unknowns contribute 0 to the sums (same convention as the category
 *  totals in MfHoldingsSection.tsx), not excluded, so this always
 *  reflects the whole portfolio even if some holdings are missing a
 *  value. */
export async function analyzePortfolioReturn(profileId: number): Promise<PortfolioReturnSummary> {
  const holdings = await listMfHoldingsForProfile(profileId);
  const total_invested_value = sumInvested(holdings);
  const total_current_value = sumCurrent(holdings);
  const absolute_return_amt = Number((total_current_value - total_invested_value).toFixed(2));
  const absolute_return_pct =
    total_invested_value > 0
      ? Number((((total_current_value - total_invested_value) / total_invested_value) * 100).toFixed(2))
      : null;
  return {
    total_invested_value: Number(total_invested_value.toFixed(2)),
    total_current_value: Number(total_current_value.toFixed(2)),
    absolute_return_pct,
    absolute_return_amt,
    proxy_annualized_return_pct: weightedAnnualizedReturn(holdings),
  };
}

export type FundReturnSummary = {
  mf_holding_id: number;
  fund_name: string;
  scheme_code: string;
  category: string;
  invested_value: number | null;
  current_value: number | null;
  absolute_return_pct: number | null;
  absolute_return_amt: number | null;
  annualized_return_pct: number | null;
};

/** Same two metrics as analyzePortfolioReturn, per individual holding
 *  rather than rolled up -- the per-fund breakdown behind the
 *  portfolio-level summary. */
export async function analyzeFundsReturn(profileId: number): Promise<FundReturnSummary[]> {
  const holdings = await listMfHoldingsForProfile(profileId);
  return holdings.map((h) => {
    const invested = h.invested_value !== null ? Number(h.invested_value) : null;
    const current = h.current_value !== null ? Number(h.current_value) : null;
    const absolute_return_amt = invested !== null && current !== null ? Number((current - invested).toFixed(2)) : null;
    const absolute_return_pct =
      invested !== null && current !== null && invested > 0
        ? Number((((current - invested) / invested) * 100).toFixed(2))
        : null;
    return {
      mf_holding_id: h.id,
      fund_name: h.fund_name,
      scheme_code: h.scheme_code,
      category: h.category,
      invested_value: invested,
      current_value: current,
      absolute_return_pct,
      absolute_return_amt,
      annualized_return_pct: h.annualized_return_pct,
    };
  });
}

export type BenchmarkComparisonEntry = {
  fund_name: string;
  category: string;
  cap_size: string | null;
  fund_return_3y_pct: number;
  benchmark_name: string;
  benchmark_return_3y_pct: number;
  delta_pct: number;
  current_value: number;
};

export type BenchmarkComparisonResult = {
  beating: BenchmarkComparisonEntry[];
  lagging: BenchmarkComparisonEntry[];
  excluded_count: number;
  beating_total_current_value: number;
  lagging_total_current_value: number;
};

// SEBI debt-fund sub-categories with an explicit Macaulay-duration or
// maturity band, as a representative midpoint in months -- the tenure
// matched against fd_universe for a fixed_income fund's benchmark.
// Categories defined by credit quality/issuer type rather than duration
// (Corporate Bond, Credit Risk, Banking and PSU, Gilt (general),
// Dynamic Bond, Floater) have no SEBI-mandated band at all and are
// deliberately absent here -- a named gap (null), not a guessed tenure.
//
// Matched by case-insensitive substring against the real sub_category
// string, not an exact lookup -- real curated funds use non-canonical
// variants of the official SEBI names (confirmed against the live
// catalog, 2026-11-30: "Ultra Short Term Fund" for the official "Ultra
// Short Duration Fund", "Ultra Short to Short Term Fund" spanning two
// bands). Order matters: longer/more specific phrases must be checked
// before the shorter phrases they contain (e.g. "ultra short to short"
// before "ultra short" and "short term", "medium to long duration"
// before "medium duration" and "long duration"). The composite "ultra
// short to short" is matched to Short Duration's band (24mo) -- the
// longer of the two named bands, read as "can extend out to".
const DEBT_TENURE_MONTHS_BY_KEYWORD: { keyword: string; months: number }[] = [
  { keyword: "gilt fund with 10 year constant duration", months: 120 },
  { keyword: "ultra short to short", months: 24 },
  { keyword: "medium to long duration", months: 66 },
  { keyword: "overnight", months: 0.03 },
  { keyword: "liquid", months: 1.5 },
  { keyword: "money market", months: 6 },
  { keyword: "ultra short", months: 4.5 },
  { keyword: "low duration", months: 9 },
  { keyword: "medium duration", months: 42 },
  { keyword: "long duration", months: 120 },
  { keyword: "short duration", months: 24 },
  { keyword: "short term", months: 24 },
];

function debtTenureMonthsForSubCategory(subCategory: string): number | null {
  const normalized = subCategory.toLowerCase();
  const match = DEBT_TENURE_MONTHS_BY_KEYWORD.find(({ keyword }) => normalized.includes(keyword));
  return match ? match.months : null;
}

/** Highest fd_universe rate whose tenure range actually contains the
 *  target day count; if no row's range contains it (a real gap in the
 *  curated rate schedule -- normal, not a data-quality problem the way
 *  a NAV gap would be), falls back to the single closest bucket by
 *  distance rather than giving up -- an approximate tenure match is
 *  still a meaningful comparison, unlike a stale NAV. */
export async function bestFdRateForTenureMonths(months: number): Promise<number | null> {
  const targetDays = Math.floor(months * (365 / 12));
  const { rows: containing } = await pool.query<{ rate_pct: string }>(
    `SELECT rate_pct FROM fd_universe WHERE tenure_start_days <= $1 AND tenure_end_days >= $1 ORDER BY rate_pct DESC LIMIT 1`,
    [targetDays]
  );
  if (containing.length > 0) return Number(containing[0].rate_pct);

  const { rows: nearest } = await pool.query<{ rate_pct: string }>(
    `SELECT rate_pct, LEAST(ABS(tenure_start_days - $1), ABS(tenure_end_days - $1)) AS distance
     FROM fd_universe
     ORDER BY distance ASC, rate_pct DESC
     LIMIT 1`,
    [targetDays]
  );
  return nearest.length > 0 ? Number(nearest[0].rate_pct) : null;
}

// Hybrid's FD leg always uses a 60-month tenure regardless of
// sub_category (settled 2026-11-30) -- unlike fixed_income, where the
// tenure varies by sub_category, hybrid funds generally run a longer-
// duration debt sleeve and a single reference tenure is simpler and
// defensible enough not to need per-sub_category variation.
const HYBRID_DEBT_TENURE_MONTHS = 60;

/** mf_universe_id override (for funds whose real equity/debt split is
 *  known and differs meaningfully from the category default -- Balanced
 *  Advantage/Dynamic Asset Allocation funds, whose whole premise is
 *  shifting that split with market valuation) takes precedence over the
 *  sub_category default. Null if neither an override nor a default row
 *  exists for this sub_category -- a named gap, not a guess. */
async function hybridWeightsForHolding(
  mfUniverseId: number,
  subCategory: string
): Promise<{ equityWeight: number; debtWeight: number } | null> {
  const { rows } = await pool.query<{ equity_weight: string; debt_weight: string }>(
    `SELECT equity_weight, debt_weight FROM mf_benchmark_weights
     WHERE sub_category = $1 AND (mf_universe_id = $2 OR mf_universe_id IS NULL)
     ORDER BY mf_universe_id IS NULL ASC
     LIMIT 1`,
    [subCategory, mfUniverseId]
  );
  if (rows.length === 0) return null;
  return { equityWeight: Number(rows[0].equity_weight), debtWeight: Number(rows[0].debt_weight) };
}

/** Compares every holding's 3yr CAGR against a category-appropriate
 *  benchmark: equity against the matched cap_size index fund (unchanged
 *  from before); fixed_income against the top FD rate for a tenure
 *  derived from sub_category; hybrid against a blend of the Nifty 500
 *  benchmark return and the 60-month FD rate, weighted per
 *  hybridWeightsForHolding. 3yr CAGR specifically (not all 5 periods):
 *  the standard horizon for judging "has this fund beaten its
 *  benchmark" rather than noisy 1-month/6-month swings. A holding
 *  excluded from comparison (missing 3yr return, no tenure/weight
 *  derivable, no matching equity benchmark curated for that cap_size)
 *  is counted, not guessed. */
export async function analyzeBenchmarkComparison(profileId: number): Promise<BenchmarkComparisonResult> {
  const { rows } = await pool.query<{
    mf_universe_id: number;
    fund_name: string;
    cap_size: string | null;
    sub_category: string;
    return_3y_pct: string | null;
    category: string;
    current_value: string | null;
  }>(
    `SELECT u.id AS mf_universe_id, u.name AS fund_name, u.cap_size, u.sub_category, u.return_3y_pct, u.category,
            h.current_value
     FROM mf_holdings h
     JOIN mf_universe u ON u.id = h.mf_universe_id
     WHERE h.investor_profile_id = $1`,
    [profileId]
  );

  const { rows: equityBenchmarkRows } = await pool.query<{
    cap_size: string;
    name: string;
    return_3y_pct: string | null;
  }>(`SELECT cap_size, name, return_3y_pct FROM mf_universe WHERE is_benchmark = true AND category = 'equity'`);
  const equityBenchmarkByCapSize = new Map(equityBenchmarkRows.map((b) => [b.cap_size, b]));
  const nifty500 = equityBenchmarkRows.find((b) => b.cap_size === "diversified") ?? null;

  const beating: BenchmarkComparisonEntry[] = [];
  const lagging: BenchmarkComparisonEntry[] = [];
  let excluded_count = 0;

  const record = (
    row: (typeof rows)[number],
    benchmarkName: string,
    benchmarkReturn3yPct: number | null
  ) => {
    if (row.return_3y_pct === null || benchmarkReturn3yPct === null) {
      excluded_count++;
      return;
    }
    const fund_return_3y_pct = Number(row.return_3y_pct);
    const entry: BenchmarkComparisonEntry = {
      fund_name: row.fund_name,
      category: row.category,
      cap_size: row.cap_size,
      fund_return_3y_pct,
      benchmark_name: benchmarkName,
      benchmark_return_3y_pct: Number(benchmarkReturn3yPct.toFixed(2)),
      delta_pct: Number((fund_return_3y_pct - benchmarkReturn3yPct).toFixed(2)),
      current_value: row.current_value !== null ? Number(row.current_value) : 0,
    };
    if (entry.delta_pct >= 0) beating.push(entry);
    else lagging.push(entry);
  };

  for (const row of rows) {
    if (row.category === "equity") {
      const benchmark = row.cap_size ? equityBenchmarkByCapSize.get(row.cap_size) : undefined;
      if (!benchmark) {
        excluded_count++;
        continue;
      }
      record(row, benchmark.name, benchmark.return_3y_pct !== null ? Number(benchmark.return_3y_pct) : null);
      continue;
    }

    if (row.category === "fixed_income") {
      const tenureMonths = debtTenureMonthsForSubCategory(row.sub_category);
      if (tenureMonths === null) {
        excluded_count++;
        continue;
      }
      const fdRate = await bestFdRateForTenureMonths(tenureMonths);
      record(row, `Top FD rate (${tenureMonths}mo)`, fdRate);
      continue;
    }

    // hybrid
    const weights = await hybridWeightsForHolding(row.mf_universe_id, row.sub_category);
    if (!weights || !nifty500 || nifty500.return_3y_pct === null) {
      excluded_count++;
      continue;
    }
    const fdRate = await bestFdRateForTenureMonths(HYBRID_DEBT_TENURE_MONTHS);
    if (fdRate === null) {
      excluded_count++;
      continue;
    }
    const blended = weights.equityWeight * Number(nifty500.return_3y_pct) + weights.debtWeight * fdRate;
    record(
      row,
      `Blended: ${(weights.equityWeight * 100).toFixed(0)}% Nifty 500 + ${(weights.debtWeight * 100).toFixed(0)}% FD (${HYBRID_DEBT_TENURE_MONTHS}mo)`,
      blended
    );
  }

  beating.sort((a, b) => b.delta_pct - a.delta_pct);
  lagging.sort((a, b) => a.delta_pct - b.delta_pct);

  const sumEntryCurrentValue = (entries: BenchmarkComparisonEntry[]) =>
    Number(entries.reduce((sum, e) => sum + e.current_value, 0).toFixed(2));

  return {
    beating,
    lagging,
    excluded_count,
    beating_total_current_value: sumEntryCurrentValue(beating),
    lagging_total_current_value: sumEntryCurrentValue(lagging),
  };
}

export type AssetComposition = {
  equity_invested: number;
  fixed_income_invested: number;
  hybrid_invested: number;
  equity_pct_of_equity_and_fi: number | null;
  fixed_income_pct_of_equity_and_fi: number | null;
};

/** By invested value, not current value -- composition of what was put
 *  in, not what it's grown/shrunk into. Hybrid is reported on its own,
 *  not folded into either bucket: a hybrid fund holds both equity and
 *  debt internally in a proportion this app doesn't track per fund (see
 *  analyzeBenchmarkComparison's comment), so splitting it between the
 *  two buckets would mean guessing that proportion. The _pct_of_
 *  fields are therefore of the equity+fixed_income pool only, excluding
 *  hybrid -- matching simulateAllocationShift below, which only ever
 *  reallocates within that same pool. */
export async function analyzeAssetComposition(profileId: number): Promise<AssetComposition> {
  const holdings = await listMfHoldingsForProfile(profileId);
  const equity_invested = Number(sumInvested(holdings.filter((h) => h.category === "equity")).toFixed(2));
  const fixed_income_invested = Number(
    sumInvested(holdings.filter((h) => h.category === "fixed_income")).toFixed(2)
  );
  const hybrid_invested = Number(sumInvested(holdings.filter((h) => h.category === "hybrid")).toFixed(2));
  const redistributable = equity_invested + fixed_income_invested;
  return {
    equity_invested,
    fixed_income_invested,
    hybrid_invested,
    equity_pct_of_equity_and_fi:
      redistributable > 0 ? Number(((equity_invested / redistributable) * 100).toFixed(2)) : null,
    fixed_income_pct_of_equity_and_fi:
      redistributable > 0 ? Number(((fixed_income_invested / redistributable) * 100).toFixed(2)) : null,
  };
}

export type AllocationShiftSimulation = {
  target_fixed_income_pct: number;
  baseline_total_invested: number;
  baseline_total_current: number;
  baseline_return_pct: number | null;
  hypothetical_total_current: number;
  hypothetical_return_pct: number | null;
  delta_amt: number;
  delta_pct_points: number | null;
  equity_absolute_return_pct_used: number;
  fixed_income_absolute_return_pct_used: number;
  hybrid_invested_unchanged: number;
};

/** "What if X% of my equity+fixed_income money had been in fixed_income
 *  instead?" -- NOT a real time-series simulation (no NAV replay, no
 *  per-holding start dates honored): every holding has its own real
 *  first_transaction_date, so there's no single honest time horizon to
 *  compound a hypothetical reallocation over. Instead, scales each
 *  sleeve's own already-achieved ABSOLUTE return % (current/invested,
 *  not annualized) onto the hypothetical reallocated amount -- "apply
 *  the equity sleeve's own real % gain to a bigger slice of money,
 *  apply the FI sleeve's own real % gain to a smaller slice" -- a
 *  linear approximation, clearly weaker than a true simulation but
 *  honest about what it is and fully computable from data already
 *  held. Hybrid holdings are left untouched (same reasoning as
 *  analyzeAssetComposition): only the equity/fixed_income pool is
 *  reallocated. */
export async function simulateAllocationShift(
  profileId: number,
  targetFixedIncomePct: number
): Promise<AllocationShiftSimulation> {
  if (!Number.isFinite(targetFixedIncomePct) || targetFixedIncomePct < 0 || targetFixedIncomePct > 100) {
    throw new Error("targetFixedIncomePct must be a number between 0 and 100.");
  }
  const holdings = await listMfHoldingsForProfile(profileId);

  const sleeve = (category: string) => {
    const rows = holdings.filter((h) => h.category === category);
    return { invested: sumInvested(rows), current: sumCurrent(rows) };
  };
  const equity = sleeve("equity");
  const fixedIncome = sleeve("fixed_income");
  const hybrid = sleeve("hybrid");

  const baseline_total_invested = equity.invested + fixedIncome.invested + hybrid.invested;
  const baseline_total_current = equity.current + fixedIncome.current + hybrid.current;
  const baseline_return_pct =
    baseline_total_invested > 0
      ? ((baseline_total_current - baseline_total_invested) / baseline_total_invested) * 100
      : null;

  const redistributable = equity.invested + fixedIncome.invested;
  if (redistributable <= 0 || equity.invested <= 0 || fixedIncome.invested <= 0) {
    throw new Error(
      "This simulation needs at least one equity holding and one fixed_income holding, each with a known invested value."
    );
  }
  const equityAbsoluteReturnPct = (equity.current - equity.invested) / equity.invested;
  const fiAbsoluteReturnPct = (fixedIncome.current - fixedIncome.invested) / fixedIncome.invested;

  const hypotheticalFiInvested = redistributable * (targetFixedIncomePct / 100);
  const hypotheticalEquityInvested = redistributable - hypotheticalFiInvested;
  const hypotheticalFiCurrent = hypotheticalFiInvested * (1 + fiAbsoluteReturnPct);
  const hypotheticalEquityCurrent = hypotheticalEquityInvested * (1 + equityAbsoluteReturnPct);
  const hypothetical_total_current = hypotheticalFiCurrent + hypotheticalEquityCurrent + hybrid.current;

  const hypothetical_return_pct =
    baseline_total_invested > 0
      ? ((hypothetical_total_current - baseline_total_invested) / baseline_total_invested) * 100
      : null;

  return {
    target_fixed_income_pct: targetFixedIncomePct,
    baseline_total_invested: Number(baseline_total_invested.toFixed(2)),
    baseline_total_current: Number(baseline_total_current.toFixed(2)),
    baseline_return_pct: baseline_return_pct !== null ? Number(baseline_return_pct.toFixed(2)) : null,
    hypothetical_total_current: Number(hypothetical_total_current.toFixed(2)),
    hypothetical_return_pct: hypothetical_return_pct !== null ? Number(hypothetical_return_pct.toFixed(2)) : null,
    delta_amt: Number((hypothetical_total_current - baseline_total_current).toFixed(2)),
    delta_pct_points:
      baseline_return_pct !== null && hypothetical_return_pct !== null
        ? Number((hypothetical_return_pct - baseline_return_pct).toFixed(2))
        : null,
    equity_absolute_return_pct_used: Number((equityAbsoluteReturnPct * 100).toFixed(2)),
    fixed_income_absolute_return_pct_used: Number((fiAbsoluteReturnPct * 100).toFixed(2)),
    hybrid_invested_unchanged: Number(hybrid.invested.toFixed(2)),
  };
}
