export type SettingsRow = {
  inflation_pct: string;
  start_age: number;
  end_age: number;
  current_monthly_expense_lakhs: string;
};

export type InvestmentBucketRow = {
  name: string;
  corpus_lakhs: string;
  return_pct: string;
  asset_class: "equity" | "debt" | "cash";
};

export type FlowRow = {
  age: number;
  inflow_lakhs: string;
  outflow_lakhs: string;
};

export type LumpSumRow = {
  age: number;
  amount_lakhs: string;
};

export type SwpPlanRow = {
  start_age: number;
  end_age: number;
  monthly_amount_lakhs: string;
};

export type YearPoint = {
  age: number;
  startCorpusLakhs: number;
  netFlowLakhs: number;
  endCorpusLakhs: number;
};

export function totalCorpusLakhs(buckets: InvestmentBucketRow[]): number {
  return buckets.reduce((sum, b) => sum + Number(b.corpus_lakhs), 0);
}

export function weightedReturnPct(buckets: InvestmentBucketRow[]): number {
  const total = totalCorpusLakhs(buckets);
  if (total <= 0) return 0;
  return (
    buckets.reduce(
      (sum, b) => sum + Number(b.corpus_lakhs) * Number(b.return_pct),
      0
    ) / total
  );
}

/** Real growth factor after flows: Fisher-style (1+r)/(1+i) - 1, then compound. */
function realGrowthFactor(portfolioReturnPct: number, inflationPct: number): number {
  const r = portfolioReturnPct / 100;
  const i = inflationPct / 100;
  return (1 + r) / (1 + i);
}

function sumLumpsByAge(
  rows: LumpSumRow[],
  startAge: number,
  endAge: number
): Map<number, number> {
  const map = new Map<number, number>();
  for (const l of rows) {
    if (l.age < startAge || l.age > endAge) continue;
    const amt = Number(l.amount_lakhs);
    map.set(l.age, (map.get(l.age) ?? 0) + amt);
  }
  return map;
}

/** Annual SWP outflow (lakhs) per age from monthly plans over inclusive age ranges. */
function swpAnnualByAge(
  plans: SwpPlanRow[],
  startAge: number,
  endAge: number
): Map<number, number> {
  const map = new Map<number, number>();
  for (const plan of plans) {
    const monthly = Number(plan.monthly_amount_lakhs);
    if (!Number.isFinite(monthly) || monthly <= 0) continue;
    const from = Math.max(startAge, plan.start_age);
    const to = Math.min(endAge, plan.end_age);
    if (from > to) continue;
    const annual = monthly * 12;
    for (let age = from; age <= to; age++) {
      map.set(age, (map.get(age) ?? 0) + annual);
    }
  }
  return map;
}

/** Derives a single flat SWP band (start_age-end_age, the real plan's
 *  current_monthly_expense_lakhs) for the "real" (not what-if) projection --
 *  swpSwap branch: the live Dashboard/Growth calculation uses this instead
 *  of a saved, age-banded SWP assumption (that mechanism -- migration 004's
 *  swp_plans table and its own admin UI -- was removed outright once this
 *  was verified correct; see migration 028).
 *
 *  Deliberately does NOT multiply by any inflation factor here, even
 *  though the whole point is "grows with inflation" -- buildProjection
 *  already operates in real (today's-rupees) terms throughout: every
 *  flow/lump-sum/SWP amount is a flat, nominal-at-that-age-year figure,
 *  and realGrowthFactor nets inflation out of the corpus's own growth
 *  rate rather than inflating withdrawals forward. A withdrawal that's
 *  flat in real terms is mathematically identical to one that grows with
 *  inflation in nominal terms -- the real-terms modeling IS the inflation
 *  adjustment, so an single unchanging band across the whole horizon is
 *  already correct, not a simplification pending a follow-up fix.
 *
 *  Returns [] (no withdrawal at all) when the figure isn't set yet (0 or
 *  non-finite) -- a named gap, same convention as every other "not filled
 *  in yet" case in this app, not a guess at what the user might mean. */
export function expenseDerivedSwp(settings: SettingsRow): SwpPlanRow[] {
  const monthly = Number(settings.current_monthly_expense_lakhs);
  if (!Number.isFinite(monthly) || monthly <= 0) return [];
  return [
    {
      start_age: settings.start_age,
      end_age: settings.end_age,
      monthly_amount_lakhs: String(monthly),
    },
  ];
}

/** The NOMINAL (actual rupees at that future age, not today's rupees)
 *  monthly SWP the real plan's current_monthly_expense_lakhs implies at a
 *  given age -- a standalone, user-facing "what will I actually need to
 *  withdraw at age X" figure, distinct from expenseDerivedSwp above. At
 *  start_age this equals current_monthly_expense_lakhs exactly (zero years
 *  of inflation have elapsed); at any later age it's that figure compounded
 *  by inflation_pct for (age - start_age) years, same annual-compounding
 *  convention as realGrowthFactor elsewhere in this file.
 *
 *  Deliberately NOT fed into buildProjection -- that engine already models
 *  every flow in real terms (see expenseDerivedSwp's comment on why a flat
 *  real band already IS the inflation-adjusted equivalent); feeding this
 *  nominal, inflation-compounded figure into it instead would double-count
 *  inflation (once via this growth, again via realGrowthFactor's own
 *  inflation netting). This function exists purely to answer the human's
 *  own future-budgeting question, not to change the corpus math. */
export function nominalMonthlySwpAtAge(settings: SettingsRow, age: number): number {
  if (age < settings.start_age) {
    throw new Error(`age (${age}) must be >= start_age (${settings.start_age}).`);
  }
  const monthly = Number(settings.current_monthly_expense_lakhs);
  const inflation = Number(settings.inflation_pct) / 100;
  const years = age - settings.start_age;
  return round4(monthly * Math.pow(1 + inflation, years));
}

/** Apply net cash flow across buckets in proportion to each bucket's balance. */
function applyNetFlowProRata(balances: number[], netFlow: number): void {
  if (netFlow === 0 || balances.length === 0) return;
  const total = balances.reduce((a, b) => a + b, 0);
  if (total > 0) {
    for (let i = 0; i < balances.length; i++) {
      balances[i] += netFlow * (balances[i] / total);
    }
    return;
  }
  const each = netFlow / balances.length;
  for (let i = 0; i < balances.length; i++) {
    balances[i] += each;
  }
}

export function buildProjection(
  settings: SettingsRow,
  buckets: InvestmentBucketRow[],
  flows: FlowRow[],
  lumpSumOutgoes: LumpSumRow[] = [],
  lumpSumInflows: LumpSumRow[] = [],
  swpPlans: SwpPlanRow[] = []
): YearPoint[] {
  const startAge = settings.start_age;
  const endAge = settings.end_age;
  const inflationPct = Number(settings.inflation_pct);

  const flowMap = new Map<number, { in: number; out: number }>();
  for (const f of flows) {
    flowMap.set(f.age, {
      in: Number(f.inflow_lakhs),
      out: Number(f.outflow_lakhs),
    });
  }
  const lumpOutMap = sumLumpsByAge(lumpSumOutgoes, startAge, endAge);
  const lumpInMap = sumLumpsByAge(lumpSumInflows, startAge, endAge);
  const swpMap = swpAnnualByAge(swpPlans, startAge, endAge);

  const bucketReturns = buckets.map((b) => Number(b.return_pct));
  let balances = buckets.map((b) => Number(b.corpus_lakhs));

  if (balances.length === 0) {
    balances = [0];
    bucketReturns.push(0);
  }

  const points: YearPoint[] = [];

  for (let age = startAge; age <= endAge; age++) {
    const startCorpus = balances.reduce((a, b) => a + b, 0);
    const fl = flowMap.get(age) ?? { in: 0, out: 0 };
    const lumpOut = lumpOutMap.get(age) ?? 0;
    const lumpIn = lumpInMap.get(age) ?? 0;
    const swpOut = swpMap.get(age) ?? 0;
    const netFlow = fl.in - fl.out + lumpIn - lumpOut - swpOut;

    applyNetFlowProRata(balances, netFlow);

    for (let i = 0; i < balances.length; i++) {
      const growth = realGrowthFactor(bucketReturns[i], inflationPct);
      balances[i] *= growth;
    }

    const endCorpus = balances.reduce((a, b) => a + b, 0);

    points.push({
      age,
      startCorpusLakhs: round4(startCorpus),
      netFlowLakhs: round4(netFlow),
      endCorpusLakhs: round4(endCorpus),
    });
  }

  return points;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/** First age (year-end) where corpus is zero or negative; null if it never runs out. */
export function corpusDepletionAge(points: YearPoint[]): number | null {
  for (const p of points) {
    if (p.endCorpusLakhs <= 0) return p.age;
  }
  return null;
}

/** Simple-interest growth over a (possibly fractional) number of years --
 *  no compounding, no inflation adjustment. Not for the retirement engine
 *  itself; this is the MF screener's savings-account baseline (see
 *  design_considerations.txt, E3): real savings accounts compute interest
 *  daily but only credit it periodically (monthly/quarterly), which mutes
 *  the compounding effect enough that simple interest is a reasonable
 *  approximation there -- unlike buildProjection's real-compounding model,
 *  which is the right one for actual investment buckets. Supports
 *  fractional years (e.g. 0.5 for a 6-month horizon).
 *
 *  Returns the resulting amount, not the gain -- callers that want "how
 *  much more than principal" subtract principalLakhs themselves, same as
 *  buildProjection's callers compute their own deltas from endCorpusLakhs. */
export function simpleInterestGrowthLakhs(
  principalLakhs: number,
  annualRatePct: number,
  years: number
): number {
  return round4(principalLakhs * (1 + (annualRatePct / 100) * years));
}
