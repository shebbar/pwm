import { pool } from "./db.js";
import { bestFdRateForTenureMonths } from "./portfolio-analysis.js";
import { simpleInterestGrowthLakhs } from "./projection.js";

// MF screener feature (design_considerations.md, git-ignored) -- E1/E2/E3:
// profile+amount selection, duration capture, and the conservative/
// moderate/aggressive gain-loss figures that feed E4 (still Open, UI not
// built yet -- these are the underlying functions only).

// Savings-account baseline rate -- hardcoded (decided 2026-11-30, see E3 in
// design_considerations.md) rather than a configurable setting. Every E3
// figure is a gain/loss *relative to* leaving the money in savings at this
// rate, not an absolute return.
export const SAVINGS_RATE_PCT = 3.0;

export type DurationBandKey = "lt_6m" | "6m_1y" | "1_2y" | "2_4y" | "4_7y" | "gte_7y";

export type DurationBand = {
  key: DurationBandKey;
  label: string;
  months: number;
};

// Representative midpoint (in months) for each band -- E3's calculations
// need a single number to run the sliding window / FD-tenure lookup
// against, not a range. The single source of truth for both the E2 picker
// (frontend fetches this list rather than hardcoding its own copy) and
// E3's math. The open-ended "7+ years" band is capped at 84 months (7
// years) rather than left unbounded -- the longest horizon this app can
// actually back with real data (NAV history starts ~2013, FD tenure bands
// don't extend indefinitely either).
export const DURATION_BANDS: DurationBand[] = [
  { key: "lt_6m", label: "< 6 months", months: 3 },
  { key: "6m_1y", label: "6 months - 1 year", months: 9 },
  { key: "1_2y", label: "1 - 2 years", months: 18 },
  { key: "2_4y", label: "2 - 4 years", months: 36 },
  { key: "4_7y", label: "4 - 7 years", months: 66 },
  { key: "gte_7y", label: "7+ years", months: 84 },
];

const MS_PER_DAY = 24 * 60 * 60 * 1000;
// Same gap tolerance as data.ts's recomputeMfReturns -- a sliding window
// whose actual end date drifts further than this from the target duration
// (we ran out of NAV history before finding a matching end date) is
// skipped, not forced to a wrong duration.
const NAV_DATE_TOLERANCE_DAYS = 10;

/** The single equity benchmark used for "aggressive" throughout E3 --
 *  Nifty 500 (diversified), the same proxy analyzeBenchmarkComparison
 *  uses for hybrid funds' equity leg. Not cap-size-matched per holding
 *  like equity benchmarking elsewhere: E3 runs before any specific fund
 *  is chosen, so there's no holding's cap_size to match against yet, only
 *  a general "aggressive == equity" proxy. */
async function equityBenchmarkFund(): Promise<{ id: number; name: string } | null> {
  const { rows } = await pool.query<{ id: number; name: string }>(
    `SELECT id, name FROM mf_universe WHERE is_benchmark = true AND category = 'equity' AND cap_size = 'diversified' LIMIT 1`
  );
  return rows[0] ?? null;
}

async function fundNavSeriesAsc(mfUniverseId: number): Promise<{ nav: number; navDate: Date }[]> {
  const { rows } = await pool.query<{ nav: string; nav_date: string }>(
    `SELECT nav, nav_date FROM mf_navs WHERE mf_universe_id = $1 ORDER BY nav_date ASC`,
    [mfUniverseId]
  );
  return rows.map((r) => ({ nav: Number(r.nav), navDate: new Date(r.nav_date) }));
}

/** Two-pointer sliding window over a fund's full NAV history: for every
 *  possible start date (`left`), finds the first NAV at least `months`
 *  later, and tracks the best/worst point-to-point return across every
 *  such window. `right` only ever advances as `left` advances -- it never
 *  resets back -- which is what makes this O(n) rather than O(n^2) (the
 *  user's own proposed technique, design_considerations.md E3). Scoped to
 *  a single fund (the benchmark), deliberately not run across every fund
 *  in mf_universe -- see E3's "Decided" section for why that was rejected
 *  (survivorship bias, single-fund noise that doesn't generalize to "what
 *  an aggressive investor should expect"). Returns null if no window in
 *  the fund's history actually spans close to the target duration (not
 *  enough history yet). */
function slidingWindowBestWorst(
  series: { nav: number; navDate: Date }[],
  months: number
): { bestPct: number; worstPct: number } | null {
  const targetMs = Math.floor(months * (365 / 12)) * MS_PER_DAY;
  let best: number | null = null;
  let worst: number | null = null;
  let right = 0;
  for (let left = 0; left < series.length; left++) {
    if (right < left) right = left;
    while (
      right < series.length - 1 &&
      series[right].navDate.getTime() - series[left].navDate.getTime() < targetMs
    ) {
      right++;
    }
    const gapMs = series[right].navDate.getTime() - series[left].navDate.getTime();
    if (right === left || Math.abs(gapMs - targetMs) / MS_PER_DAY > NAV_DATE_TOLERANCE_DAYS) continue;
    const windowPct = (series[right].nav / series[left].nav - 1) * 100;
    if (best === null || windowPct > best) best = windowPct;
    if (worst === null || windowPct < worst) worst = windowPct;
  }
  if (best === null || worst === null) return null;
  return { bestPct: Number(best.toFixed(2)), worstPct: Number(worst.toFixed(2)) };
}

// Moderate's blend ratio: SEBI's "Aggressive Hybrid Fund" category (65%
// equity / 35% debt) is the closest real-world match for what a retail
// investor means by "moderate risk" here -- despite the SEBI category
// name, 65/35 reads as moderate-growth, not aggressive, next to a 100%
// equity "aggressive appetite" option. Read from mf_benchmark_weights
// (already built for hybrid benchmarking) rather than hardcoded math, so
// it's retunable via a data change, no code change needed.
const MODERATE_BLEND_SUB_CATEGORY = "Aggressive Hybrid Fund";

async function moderateBlendWeights(): Promise<{ equityWeight: number; debtWeight: number } | null> {
  const { rows } = await pool.query<{ equity_weight: string; debt_weight: string }>(
    `SELECT equity_weight, debt_weight FROM mf_benchmark_weights WHERE sub_category = $1 AND mf_universe_id IS NULL`,
    [MODERATE_BLEND_SUB_CATEGORY]
  );
  if (rows.length === 0) return null;
  return { equityWeight: Number(rows[0].equity_weight), debtWeight: Number(rows[0].debt_weight) };
}

export type RiskAppetiteFigures = {
  duration_months: number;
  savings_rate_pct: number;
  best_fd_rate_pct: number | null;
  benchmark_fund_name: string | null;
  benchmark_best_window_pct: number | null;
  benchmark_worst_window_pct: number | null;
  conservative_gain_lakhs: number | null;
  aggressive_gain_lakhs: number | null;
  aggressive_loss_lakhs: number | null;
  moderate_gain_lakhs: number | null;
  moderate_loss_lakhs: number | null;
  // E4 fields -- the raw (NOT netted against the savings baseline) ending
  // principal in each scenario, for the "your principal may become only
  // Rs X" framing. Distinct from the *_loss_lakhs fields above (which are
  // gain/loss *relative to* the savings baseline, used by the earlier E3
  // preview) -- E4 needs the actual rupee amount the principal could
  // shrink (or grow) to, not a delta against a baseline.
  base_return_lakhs: number;
  conservative_worst_value_lakhs: number;
  moderate_worst_value_lakhs: number | null;
  aggressive_worst_value_lakhs: number | null;
};

/** E3's 5 figures, all relative to the savings-account baseline
 *  (SAVINGS_RATE_PCT applied via simpleInterestGrowthLakhs): conservative
 *  from the best FD rate for this duration, aggressive from the live
 *  sliding-window best/worst return of the equity benchmark, moderate as
 *  a blend of the two. Everything here is either derived live from real
 *  NAV/FD data already stored (no invented numbers, no manually-
 *  maintained lookup table) or a named gap (null) when the underlying
 *  data can't support the calculation yet -- see E3's "Decided" section
 *  in design_considerations.md for the full reasoning and the
 *  alternatives it rejected. */
export async function calculateRiskAppetiteFigures(
  amountLakhs: number,
  durationMonths: number
): Promise<RiskAppetiteFigures> {
  const years = durationMonths / 12;
  const savingsGrowthLakhs = simpleInterestGrowthLakhs(amountLakhs, SAVINGS_RATE_PCT, years) - amountLakhs;

  const fdRate = await bestFdRateForTenureMonths(durationMonths);
  const conservativeGainLakhs =
    fdRate !== null
      ? Number((simpleInterestGrowthLakhs(amountLakhs, fdRate, years) - amountLakhs - savingsGrowthLakhs).toFixed(2))
      : null;

  const benchmark = await equityBenchmarkFund();
  let aggressiveGainLakhs: number | null = null;
  let aggressiveLossLakhs: number | null = null;
  let bestWindowPct: number | null = null;
  let worstWindowPct: number | null = null;
  if (benchmark) {
    const series = await fundNavSeriesAsc(benchmark.id);
    const window = slidingWindowBestWorst(series, durationMonths);
    if (window) {
      bestWindowPct = window.bestPct;
      worstWindowPct = window.worstPct;
      aggressiveGainLakhs = Number(
        (amountLakhs * (1 + window.bestPct / 100) - amountLakhs - savingsGrowthLakhs).toFixed(2)
      );
      aggressiveLossLakhs = Number(
        (amountLakhs * (1 + window.worstPct / 100) - amountLakhs - savingsGrowthLakhs).toFixed(2)
      );
    }
  }

  let moderateGainLakhs: number | null = null;
  let moderateLossLakhs: number | null = null;
  const blend = await moderateBlendWeights();
  if (blend && conservativeGainLakhs !== null && aggressiveGainLakhs !== null && aggressiveLossLakhs !== null) {
    moderateGainLakhs = Number(
      (blend.equityWeight * aggressiveGainLakhs + blend.debtWeight * conservativeGainLakhs).toFixed(2)
    );
    moderateLossLakhs = Number(
      (blend.equityWeight * aggressiveLossLakhs + blend.debtWeight * conservativeGainLakhs).toFixed(2)
    );
  }

  // E4: raw ending principal per scenario (not netted against savings).
  // Conservative is always "assured" by definition (FD principal doesn't
  // shrink) -- the full amount, not amount + conservativeGain, since
  // conservativeGain is itself relative to the savings baseline, not the
  // ending value. Aggressive's worst case is the benchmark's own worst
  // window applied directly to the principal. Moderate's worst case only
  // lets the equity-weighted slice take that hit -- the debt-weighted
  // slice keeps its full value, same "debt leg is assured" assumption as
  // conservative.
  const baseReturnLakhs = Number(simpleInterestGrowthLakhs(amountLakhs, SAVINGS_RATE_PCT, years).toFixed(2));
  const conservativeWorstValueLakhs = Number(amountLakhs.toFixed(2));
  const aggressiveWorstValueLakhs =
    worstWindowPct !== null ? Number((amountLakhs * (1 + worstWindowPct / 100)).toFixed(2)) : null;
  const moderateWorstValueLakhs =
    blend && aggressiveWorstValueLakhs !== null
      ? Number((blend.equityWeight * aggressiveWorstValueLakhs + blend.debtWeight * amountLakhs).toFixed(2))
      : null;

  return {
    duration_months: durationMonths,
    savings_rate_pct: SAVINGS_RATE_PCT,
    best_fd_rate_pct: fdRate,
    benchmark_fund_name: benchmark?.name ?? null,
    benchmark_best_window_pct: bestWindowPct,
    benchmark_worst_window_pct: worstWindowPct,
    conservative_gain_lakhs: conservativeGainLakhs,
    aggressive_gain_lakhs: aggressiveGainLakhs,
    aggressive_loss_lakhs: aggressiveLossLakhs,
    moderate_gain_lakhs: moderateGainLakhs,
    moderate_loss_lakhs: moderateLossLakhs,
    base_return_lakhs: baseReturnLakhs,
    conservative_worst_value_lakhs: conservativeWorstValueLakhs,
    moderate_worst_value_lakhs: moderateWorstValueLakhs,
    aggressive_worst_value_lakhs: aggressiveWorstValueLakhs,
  };
}
