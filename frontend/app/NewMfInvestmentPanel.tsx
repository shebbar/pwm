"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  BANK_TYPE_LABELS,
  fetchBenchmarkComparison,
  fetchCategoryBreakdown,
  fetchDirectVsRegular,
  fetchDurationBands,
  fetchFdOptions,
  fetchInvestorProfiles,
  fetchMfHoldingsForProfile,
  fetchMfInvestmentDraft,
  fetchMfInvestmentDrafts,
  fetchMfUniverse,
  fetchMfUniverseCustomReturn,
  fetchPortfolioReturn,
  fetchRiskAppetiteFigures,
  isInsured,
  MF_CATEGORY_LABELS,
  saveMfInvestmentDraft,
  type BenchmarkComparisonResult,
  type CategoryBreakdown,
  type DirectVsRegularSummary,
  type DurationBand,
  type DurationBandKey,
  type FdOptionRow,
  type FdOptionsResult,
  type InvestorProfile,
  type MfCategory,
  type MfInvestmentDraft,
  type MfInvestmentDraftListItem,
  type MfUniverseFund,
  type PortfolioReturnSummary,
  type RiskAppetiteFigures,
  streamMfAgentMessage,
} from "@/lib/api";

function formatLakhs(n: number): string {
  return new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(n);
}

function formatSigned(n: number): string {
  const formatted = formatLakhs(Math.abs(n));
  return n < 0 ? `-₹${formatted}L` : `+₹${formatted}L`;
}

// Curated fallback for "Not sure" (E2) -- a real agent-assisted duration
// conversation is future scope (design_considerations.md E2/E6, the
// agent is expected to grow into this); these two quick questions are
// the placeholder version, each mapping straight to one of the real
// duration bands rather than a separate heuristic.
const NOT_SURE_PROMPTS: { text: string; targetKey: DurationBandKey }[] = [
  {
    text: "There's a known expense or event coming up that will need this money.",
    targetKey: "1_2y",
  },
  {
    text: "It's just sitting as extra savings and I'd like to earn more on it.",
    targetKey: "gte_5y",
  },
];

function StateChip({ label, value }: { label: string; value: string | null }) {
  return (
    <span
      className={`rounded-full px-2.5 py-1 text-xs font-medium ${
        value
          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
          : "bg-zinc-100 text-zinc-400 dark:bg-zinc-900 dark:text-zinc-600"
      }`}
    >
      {label}: {value ?? "—"}
    </span>
  );
}

type RiskAppetiteKey = "conservative" | "moderate" | "aggressive";

const RISK_LABELS: Record<RiskAppetiteKey, string> = {
  conservative: "Conservative",
  moderate: "Moderate",
  aggressive: "Aggressive",
};

function RiskOptionCard({
  index,
  label,
  text,
  selected,
  disabled,
  onClick,
}: {
  index: number;
  label: string;
  text: string;
  selected: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`block w-full rounded-lg border p-3 text-left text-sm disabled:cursor-not-allowed disabled:opacity-50 ${
        selected
          ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
          : "border-zinc-300 text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900"
      }`}
    >
      <span className="font-semibold">
        {index}. {label}:
      </span>{" "}
      {text}
    </button>
  );
}

// When the benchmark's own worst historical window for a duration is
// still a net gain (its NAV history is only ~7 years deep -- see
// design_considerations.md E3 -- so no real down-market window has shown
// up yet for every duration), "principal may become only Rs X" would
// literally describe a gain, not a loss. Rather than hide or fudge that
// number, surface it honestly with this note instead of silently
// presenting a "may become only" framing that implies a loss which isn't
// actually in the data.
function principalNote(worstValueLakhs: number | null, amountLakhs: number): string | null {
  if (worstValueLakhs === null || worstValueLakhs < amountLakhs) return null;
  return "This benchmark's worst historical window for this duration was still a net gain, not a loss -- reflects its limited (~7yr) track record, not a guarantee against loss.";
}

// E5: FD is only in scope for conservative (2026-12-01, corrected -- FD
// is a conservative-only instrument; moderate's "safer" leg comes from
// Fixed Income *mutual funds* in E6's MF shortlist instead, not actual
// bank FDs, matching E6's own duration/risk -> mf category table, which
// already treats moderate and aggressive the same way: both get an MF
// list, neither gets the FD table).
function fdInScope(riskAppetiteKey: RiskAppetiteKey | ""): boolean {
  return riskAppetiteKey === "conservative";
}

// E6: shown for moderate/aggressive only -- conservative's whole leg is
// E5's FD table, never an MF list. A type predicate (not a plain
// boolean) so the "moderate"/"aggressive" narrowing carries into
// MF_CATEGORY_MAP's lookup below, which has no "conservative" key.
function mfInScope(riskAppetiteKey: RiskAppetiteKey | ""): riskAppetiteKey is "moderate" | "aggressive" {
  return riskAppetiteKey === "moderate" || riskAppetiteKey === "aggressive";
}

// Duration x risk -> qualifying mf_universe categories, per
// design_considerations.md's E6 table (confirmed 2026-12-01, category-
// level only, no sub-category narrowing -- both decided explicitly).
// Category order within each cell matches the doc's own column order
// (e.g. "H, FI" lists Hybrid before Fixed Income).
const MF_CATEGORY_MAP: Record<"moderate" | "aggressive", Record<DurationBandKey, MfCategory[]>> = {
  moderate: {
    lt_6m: ["fixed_income"],
    "6m_1y": ["fixed_income"],
    "1_2y": ["hybrid", "fixed_income"],
    "2_5y": ["equity", "hybrid"],
    gte_5y: ["equity"],
  },
  aggressive: {
    lt_6m: ["hybrid"],
    "6m_1y": ["equity", "hybrid"],
    "1_2y": ["equity", "hybrid"],
    "2_5y": ["equity"],
    gte_5y: ["equity"],
  },
};

// 5yr/3yr/1yr/6mo, longest first -- same order already settled on for
// MfUniverseSection's return columns. 1mo is deliberately excluded here
// too (same reasoning as that page's selectable "Analyze" periods): too
// short/noisy a window to inform a shortlist pick.
const CATEGORY_LIST_RETURN_COLUMNS: { field: keyof MfUniverseFund; label: string }[] = [
  { field: "return_5y_pct", label: "5yr" },
  { field: "return_3y_pct", label: "3yr" },
  { field: "return_1y_pct", label: "1yr" },
  { field: "return_6m_pct", label: "6mo" },
];

// Like FD's table, a literal filtered subset of Financial Data Setup ->
// MF Universe -- same fields (sub_category, cap_size, returns), just
// scoped to one category and benchmarks excluded (they're reference
// points, not real investable options). One collapsible block per
// qualifying category, open by default -- unlike the admin MF Universe
// page (which defaults every category closed because it shows all three
// at once), E6 only ever shows 1-2 categories already filtered for her
// specific situation, so there's no "too much at once" problem to guard
// against. Sorted alphabetically, not by return -- A.5's no-ranking rule
// applies here as much as anywhere else in this feature; shows all 4
// longer-horizon return periods (not just 3yr) so she isn't missing
// part of the picture, with one shared "reference only" caption rather
// than repeating it in every column header.
//
// E7.1 (select + compare) folded directly into this same table rather
// than a separate section (2026-12-01, after a full-list "select 5 then
// click Compare" design felt redundant -- the long list was already
// overwhelming on its own; a second near-identical list didn't help).
// "Select funds to compare" turns on a checkbox column over this exact
// table (max 5) -- the full list stays visible while picking, since she
// needs to see everyone to choose from. Once at least one fund is
// checked AND a valid month count is entered, the table narrows down to
// just the checked rows with an added N-month return column -- the
// actual "declutter" moment, triggered by entering a duration rather
// than a separate button. "Clear Selection" resets the pick/duration
// for another round without leaving selection mode.
function MfCategoryFundList({
  category,
  funds,
  heldFundIds,
}: {
  category: MfCategory;
  funds: MfUniverseFund[];
  heldFundIds: Set<number>;
}) {
  const rows = funds
    .filter((f) => f.category === category && !f.is_benchmark)
    .sort((a, b) => a.name.localeCompare(b.name));

  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [monthsInput, setMonthsInput] = useState("");
  const [customReturns, setCustomReturns] = useState<Record<number, number | null>>({});
  const [loadingCustomReturns, setLoadingCustomReturns] = useState(false);
  const [customReturnsError, setCustomReturnsError] = useState<string | null>(null);

  const months = Number(monthsInput);
  const monthsValid = monthsInput.trim() !== "" && Number.isInteger(months) && months >= 1 && months <= 60;
  const collapsed = selectMode && monthsValid && selected.size > 0;
  const displayRows = collapsed ? rows.filter((f) => selected.has(f.id)) : rows;

  useEffect(() => {
    let cancelled = false;
    async function run() {
      if (!monthsValid || selected.size === 0) {
        setCustomReturns({});
        return;
      }
      setLoadingCustomReturns(true);
      setCustomReturnsError(null);
      try {
        const pairs = await Promise.all(
          Array.from(selected).map((id) =>
            fetchMfUniverseCustomReturn(id, months)
              .then((r) => [id, r] as const)
              .catch(() => [id, null] as const)
          )
        );
        if (!cancelled) setCustomReturns(Object.fromEntries(pairs));
      } catch (e) {
        if (!cancelled) setCustomReturnsError(e instanceof Error ? e.message : "Failed to load returns");
      } finally {
        if (!cancelled) setLoadingCustomReturns(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [monthsValid, months, selected]);

  function toggleSelect(fundId: number) {
    setSelected((prev) => {
      if (prev.has(fundId)) {
        const next = new Set(prev);
        next.delete(fundId);
        return next;
      }
      if (prev.size >= 5) return prev;
      return new Set(prev).add(fundId);
    });
  }

  function handleClearSelection() {
    setSelected(new Set());
    setMonthsInput("");
  }

  function handleToggleSelectMode(e: React.MouseEvent) {
    e.stopPropagation(); // don't also toggle the <details> open/closed
    setSelectMode((s) => !s);
    setSelected(new Set());
    setMonthsInput("");
  }

  return (
    <details open className="mt-3 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
      <summary className="flex cursor-pointer items-center justify-between gap-2 text-sm font-medium text-zinc-800 dark:text-zinc-200">
        <span>
          {MF_CATEGORY_LABELS[category]} ({rows.length} fund{rows.length === 1 ? "" : "s"})
        </span>
        {rows.length > 0 && (
          <button
            type="button"
            onClick={handleToggleSelectMode}
            className={`rounded-lg border px-2 py-1 text-[11px] font-medium ${
              selectMode
                ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                : "border-zinc-300 text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
            }`}
          >
            {selectMode ? "Exit selection" : "Select funds to compare"}
          </button>
        )}
      </summary>
      {rows.length === 0 ? (
        <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          No funds curated in this category yet.
        </p>
      ) : (
        <>
          {selectMode && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5 text-xs text-zinc-700 dark:text-zinc-300">
                Compare returns over
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={monthsInput}
                  onChange={(e) => setMonthsInput(e.target.value)}
                  placeholder="months"
                  className="w-16 rounded-lg border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
                months
              </label>
              <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
                ({selected.size}/5 selected)
              </span>
              <button
                type="button"
                onClick={handleClearSelection}
                className="rounded-lg border border-zinc-300 px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
              >
                Clear Selection
              </button>
            </div>
          )}
          {customReturnsError && (
            <p className="mt-1 text-[11px] text-red-700 dark:text-red-400">{customReturnsError}</p>
          )}
          <div className="mt-2 overflow-x-auto">
            <table className="min-w-full text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-200 dark:border-zinc-800">
                  {selectMode && <th className="py-1.5 pr-2"></th>}
                  <th className="py-1.5 pr-3 font-medium text-zinc-500">Fund</th>
                  <th className="py-1.5 pr-3 font-medium text-zinc-500">Sub-category</th>
                  {CATEGORY_LIST_RETURN_COLUMNS.map((c) => (
                    <th key={c.field} className="py-1.5 pr-3 font-medium text-zinc-500">
                      {c.label}
                    </th>
                  ))}
                  {collapsed && (
                    <th className="py-1.5 pr-3 font-medium text-zinc-500">{months}mo</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {displayRows.map((f) => {
                  const held = heldFundIds.has(f.id);
                  return (
                    <tr
                      key={f.id}
                      className={`border-b border-zinc-100 dark:border-zinc-900 ${
                        held ? "bg-emerald-50 dark:bg-emerald-950/20" : ""
                      }`}
                    >
                      {selectMode && (
                        <td className="py-1.5 pr-2">
                          <input
                            type="checkbox"
                            checked={selected.has(f.id)}
                            disabled={!selected.has(f.id) && selected.size >= 5}
                            onChange={() => toggleSelect(f.id)}
                          />
                        </td>
                      )}
                      <td className="py-1.5 pr-3 font-medium text-zinc-800 dark:text-zinc-200">
                        {f.name}
                        {held && (
                          <span className="ml-1.5 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                            held
                          </span>
                        )}
                      </td>
                      <td className="py-1.5 pr-3 text-zinc-700 dark:text-zinc-300">{f.sub_category}</td>
                      {CATEGORY_LIST_RETURN_COLUMNS.map((c) => (
                        <td key={c.field} className="py-1.5 pr-3 tabular-nums text-zinc-700 dark:text-zinc-300">
                          {f[c.field] !== null ? `${f[c.field]}%` : "—"}
                        </td>
                      ))}
                      {collapsed && (
                        <td className="py-1.5 pr-3 tabular-nums text-zinc-700 dark:text-zinc-300">
                          {loadingCustomReturns
                            ? "…"
                            : customReturns[f.id] !== undefined && customReturns[f.id] !== null
                              ? `${customReturns[f.id]}%`
                              : "—"}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-1.5 text-[10px] text-zinc-400 dark:text-zinc-500">
            Returns shown for reference only -- not a ranking.
          </p>
        </>
      )}
    </details>
  );
}

// A literal filtered subset of the Financial Data Setup -> FD Rates
// table (same bank/type/insured/flexible badges, same tenure + rate
// columns), scoped to one duration bracket, plus an ending-value column
// specific to this flow's amount. A bank can appear multiple times, once
// per real tenure row that falls fully inside the bracket -- intentional,
// not a bug (see listFdOptionsForBracket's doc comment).
function FdOptionsTable({ rows }: { rows: FdOptionRow[] }) {
  if (rows.length === 0) {
    return (
      <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
        No FD rates on file fall fully within this duration.
      </p>
    );
  }
  return (
    <div className="mt-2 overflow-x-auto">
      <table className="min-w-full text-left text-xs">
        <thead>
          <tr className="border-b border-zinc-200 dark:border-zinc-800">
            <th className="py-1.5 pr-3 font-medium text-zinc-500">Bank</th>
            <th className="py-1.5 pr-3 font-medium text-zinc-500">Tenure (days)</th>
            <th className="py-1.5 pr-3 font-medium text-zinc-500">Rate</th>
            <th className="py-1.5 pr-3 font-medium text-zinc-500">Ending value</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.fd_universe_id} className="border-b border-zinc-100 dark:border-zinc-900">
              <td className="py-1.5 pr-3 font-medium text-zinc-800 dark:text-zinc-200">
                {row.bank_name}{" "}
                <span className="text-zinc-400 dark:text-zinc-500">({BANK_TYPE_LABELS[row.bank_type]})</span>{" "}
                <span
                  title={isInsured(row.bank_type) ? "DICGC-insured up to Rs 5L" : "Not DICGC-insured"}
                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                    isInsured(row.bank_type)
                      ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                      : "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                  }`}
                >
                  {isInsured(row.bank_type) ? "Insured ≤ ₹5L" : "Not insured"}
                </span>{" "}
                {row.flexible_fd_available && (
                  <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-medium text-sky-800 dark:bg-sky-950/50 dark:text-sky-300">
                    Flexible payout
                  </span>
                )}{" "}
                {row.is_preferred && (
                  <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                    preferred
                  </span>
                )}
                {row.is_mine && !row.is_preferred && (
                  <span className="rounded-full bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400">
                    yours
                  </span>
                )}
              </td>
              <td className="py-1.5 pr-3 tabular-nums text-zinc-700 dark:text-zinc-300">
                {row.tenure_start_days}–{row.tenure_end_days}
              </td>
              <td className="py-1.5 pr-3 tabular-nums text-zinc-700 dark:text-zinc-300">
                {row.effective_rate_pct}%
                {row.women_rate_applied && (
                  <span className="ml-1 text-[10px] text-zinc-400 dark:text-zinc-500">(women&apos;s rate)</span>
                )}
              </td>
              <td className="py-1.5 pr-3 tabular-nums text-zinc-700 dark:text-zinc-300">
                ₹{formatLakhs(row.amount_lakhs)}L
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// One-shot "Ask Agent" (E9, mfAgents branch) -- no conversation history,
// every click is a fresh call to /mf-chat via streamMfAgentMessage.
// buildMessage is called fresh on each click so it always reflects the
// current profile/selection, not whatever it was when the button mounted.
// A hook, not a single combined component, because the two call sites need
// the button and its response in different places (button 1 needs the
// response below a separate block, not right under the button).
type AskAgentState =
  | { status: "idle" }
  | { status: "streaming"; reply: string }
  | { status: "done"; reply: string }
  | { status: "error"; message: string };

function useAskAgent() {
  const [state, setState] = useState<AskAgentState>({ status: "idle" });

  async function ask(message: string) {
    setState({ status: "streaming", reply: "" });
    try {
      await streamMfAgentMessage(message, (delta) => {
        setState((s) => ({ status: "streaming", reply: (s.status === "streaming" ? s.reply : "") + delta }));
      });
      setState((s) => ({ status: "done", reply: s.status === "streaming" ? s.reply : "" }));
    } catch (e) {
      setState({ status: "error", message: e instanceof Error ? e.message : "Ask Agent failed" });
    }
  }

  return { state, ask };
}

function AskAgentReply({ state }: { state: AskAgentState }) {
  if (state.status === "idle") return null;
  if (state.status === "error") {
    return <p className="mt-2 text-xs text-red-700 dark:text-red-400">{state.message}</p>;
  }
  return (
    <p className="mt-2 whitespace-pre-wrap rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-300">
      {state.reply || "…"}
    </p>
  );
}

// Self-contained button + its own reply directly below -- for a call site
// that doesn't need to place the response anywhere else.
function AskAgentButton({ label, buildMessage }: { label: string; buildMessage: () => string }) {
  const { state, ask } = useAskAgent();
  return (
    <div className="mt-2">
      <button
        type="button"
        disabled={state.status === "streaming"}
        onClick={() => void ask(buildMessage())}
        className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900"
      >
        {state.status === "streaming" ? "Asking…" : label}
      </button>
      <AskAgentReply state={state} />
    </div>
  );
}

export default function NewMfInvestmentPanel() {
  const [profiles, setProfiles] = useState<InvestorProfile[]>([]);
  const [bands, setBands] = useState<DurationBand[]>([]);
  const [mfUniverse, setMfUniverse] = useState<MfUniverseFund[]>([]);
  // Every saved draft across every profile -- the "continue a previous
  // draft" entry point shown before any profile is picked (e.g. right
  // after an app restart), distinct from the single-profile resume
  // banner below (which only knows about whichever profile is already
  // selected).
  const [allDrafts, setAllDrafts] = useState<MfInvestmentDraftListItem[]>([]);
  // mf_universe ids the selected profile already holds -- E6 highlights
  // these rows rather than hiding them, so she can see "I already own
  // this one" without the category list silently excluding it.
  const [heldFundIds, setHeldFundIds] = useState<Set<number>>(new Set());
  const [loadingStatics, setLoadingStatics] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [profileId, setProfileId] = useState<number | "">("");
  const [amountInput, setAmountInput] = useState("");
  const [durationKey, setDurationKey] = useState<DurationBandKey | "">("");
  const [notSureOpen, setNotSureOpen] = useState(false);
  const [riskAppetiteKey, setRiskAppetiteKey] = useState<RiskAppetiteKey | "">("");
  const [fdConvenienceKey, setFdConvenienceKey] = useState<"own_only" | "open_to_explore" | "">("");

  const [figures, setFigures] = useState<RiskAppetiteFigures | null>(null);
  const [fdOptions, setFdOptions] = useState<FdOptionsResult | null>(null);
  const [fdOptionsLoading, setFdOptionsLoading] = useState(false);

  // State-persistence fix: a saved draft for the currently selected
  // profile, offered via a dismissible banner rather than silently
  // auto-applied -- she might deliberately want to start a new
  // calculation for the same profile, not necessarily resume the old one.
  const [draft, setDraft] = useState<MfInvestmentDraft | null>(null);
  const [draftDismissed, setDraftDismissed] = useState(false);
  // Set when a draft was just applied via the top-level "continue a
  // previous draft" list -- tells the per-profile fetch effect below to
  // come up already-dismissed for that one profile, so clicking
  // "Continue" doesn't immediately get followed by a second "Resume
  // where you left off?" banner asking the same thing again. A ref, not
  // state: it only needs to be read inside that effect, never render
  // anything itself.
  const resumedViaListRef = useRef<number | null>(null);

  // E7.2: "Analyse my Portfolio" -- reuses the same 4 analysis endpoints
  // already built for the Profile page's MfHoldingsSection, just a more
  // condensed summary here (full per-fund breakdown stays on that page,
  // linked rather than duplicated).
  const [portfolioAnalysis, setPortfolioAnalysis] = useState<{
    portfolioReturn: PortfolioReturnSummary;
    categoryBreakdown: CategoryBreakdown;
    directVsRegular: DirectVsRegularSummary;
    benchmarkComparison: BenchmarkComparisonResult;
  } | null>(null);
  const [analyzingPortfolio, setAnalyzingPortfolio] = useState(false);
  const [portfolioAnalysisError, setPortfolioAnalysisError] = useState<string | null>(null);
  const portfolioAskAgent = useAskAgent();

  useEffect(() => {
    Promise.all([
      fetchInvestorProfiles(),
      fetchDurationBands(),
      fetchMfUniverse(),
      fetchMfInvestmentDrafts(),
    ])
      .then(([p, b, m, d]) => {
        setProfiles(p);
        setBands(b);
        setMfUniverse(m);
        setAllDrafts(d);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load"))
      .finally(() => setLoadingStatics(false));
  }, []);

  const amountLakhs = Number(amountInput);
  const amountValid = amountInput.trim() !== "" && Number.isFinite(amountLakhs) && amountLakhs > 0;
  const selectedProfile = profiles.find((p) => p.id === profileId) ?? null;
  const selectedBand = bands.find((b) => b.key === durationKey) ?? null;

  useEffect(() => {
    const band = bands.find((b) => b.key === durationKey);
    if (!amountValid || !band) return;
    const months = band.months;
    let cancelled = false;
    async function run() {
      setError(null);
      try {
        const f = await fetchRiskAppetiteFigures(amountLakhs, months);
        if (!cancelled) setFigures(f);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed to calculate");
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [amountValid, amountLakhs, durationKey, bands]);

  useEffect(() => {
    if (profileId === "" || !amountValid || durationKey === "" || !fdInScope(riskAppetiteKey)) return;
    const id = profileId;
    const key = durationKey;
    let cancelled = false;
    async function run() {
      setFdOptionsLoading(true);
      setError(null);
      try {
        const c = await fetchFdOptions(id, amountLakhs, key);
        if (!cancelled) setFdOptions(c);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed to load FD options");
      } finally {
        if (!cancelled) setFdOptionsLoading(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [profileId, amountValid, amountLakhs, durationKey, riskAppetiteKey]);

  // Fetch the selected profile's saved draft (if any) so it can be
  // offered via the resume banner. profileId only ever goes back to ""
  // via handleProfileChange below, which clears draft state itself --
  // this effect only needs to handle the fetch path.
  useEffect(() => {
    if (profileId === "") return;
    let cancelled = false;
    fetchMfInvestmentDraft(profileId)
      .then((d) => {
        if (!cancelled) {
          setDraft(d);
          setDraftDismissed(resumedViaListRef.current === profileId);
        }
      })
      .catch(() => {
        if (!cancelled) setDraft(null);
      });
    return () => {
      cancelled = true;
    };
  }, [profileId]);

  // Which funds the selected profile already holds, for E6's "held"
  // highlight. profileId going back to "" clears it the same way
  // handleProfileChange clears draft state -- not handled here.
  useEffect(() => {
    if (profileId === "") return;
    let cancelled = false;
    fetchMfHoldingsForProfile(profileId)
      .then((holdings) => {
        if (!cancelled) setHeldFundIds(new Set(holdings.map((h) => h.mf_universe_id)));
      })
      .catch(() => {
        if (!cancelled) setHeldFundIds(new Set());
      });
    return () => {
      cancelled = true;
    };
  }, [profileId]);

  // Auto-save the in-progress state as she fills it in -- debounced so
  // typing the amount doesn't fire a save per keystroke. Best-effort: a
  // failed save just means a later resume won't have the latest state,
  // not worth surfacing as a user-facing error for a background
  // convenience feature.
  useEffect(() => {
    if (profileId === "" || !amountValid) return;
    const id = profileId;
    const handle = setTimeout(() => {
      void saveMfInvestmentDraft(id, {
        amount_lakhs: amountLakhs,
        duration_band_key: durationKey === "" ? null : durationKey,
        risk_appetite: riskAppetiteKey === "" ? null : riskAppetiteKey,
        fd_convenience: fdConvenienceKey === "" ? null : fdConvenienceKey,
      }).catch(() => {});
    }, 600);
    return () => clearTimeout(handle);
  }, [profileId, amountValid, amountLakhs, durationKey, riskAppetiteKey, fdConvenienceKey]);

  function handleResumeDraft() {
    if (!draft) return;
    setAmountInput(draft.amount_lakhs);
    setDurationKey(draft.duration_band_key ?? "");
    setRiskAppetiteKey(draft.risk_appetite ?? "");
    setFdConvenienceKey(draft.fd_convenience ?? "");
    setDraftDismissed(true);
  }

  // From the top-level "continue a previous draft" list, before any
  // profile is selected -- picks the profile AND applies that profile's
  // draft in one click, rather than requiring her to select the profile
  // first and then separately click "Resume" on the per-profile banner.
  function handleContinueDraft(item: MfInvestmentDraftListItem) {
    resumedViaListRef.current = item.investor_profile_id;
    setProfileId(item.investor_profile_id);
    setAmountInput(item.amount_lakhs);
    setDurationKey(item.duration_band_key ?? "");
    setRiskAppetiteKey(item.risk_appetite ?? "");
    setFdConvenienceKey(item.fd_convenience ?? "");
  }

  function pickDuration(key: DurationBandKey) {
    setDurationKey(key);
    setNotSureOpen(false);
    setRiskAppetiteKey("");
    setFdConvenienceKey("");
  }

  function handleAmountChange(value: string) {
    setAmountInput(value);
    setRiskAppetiteKey("");
    setFdConvenienceKey("");
  }

  function pickRisk(key: RiskAppetiteKey) {
    setRiskAppetiteKey(key);
    setFdConvenienceKey("");
  }

  function handleProfileChange(value: number | "") {
    setProfileId(value);
    setAmountInput("");
    setDurationKey("");
    setNotSureOpen(false);
    setRiskAppetiteKey("");
    setFdConvenienceKey("");
    setDraft(null);
    setDraftDismissed(false);
    setHeldFundIds(new Set());
    setPortfolioAnalysis(null);
    setPortfolioAnalysisError(null);
  }

  async function handleAnalyzePortfolio() {
    if (profileId === "") return;
    setAnalyzingPortfolio(true);
    setPortfolioAnalysisError(null);
    try {
      const [portfolioReturn, categoryBreakdown, directVsRegular, benchmarkComparison] = await Promise.all([
        fetchPortfolioReturn(profileId),
        fetchCategoryBreakdown(profileId),
        fetchDirectVsRegular(profileId),
        fetchBenchmarkComparison(profileId),
      ]);
      setPortfolioAnalysis({ portfolioReturn, categoryBreakdown, directVsRegular, benchmarkComparison });
    } catch (e) {
      setPortfolioAnalysisError(e instanceof Error ? e.message : "Failed to analyze portfolio");
    } finally {
      setAnalyzingPortfolio(false);
    }
  }

  return (
    <>
      <div className="mt-10 rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-950">
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">New MF Investment</h2>
      <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
        A guided flow for figuring out where to put a fixed amount you&apos;re ready to invest right
        now.
      </p>

      <div className="mt-4 flex flex-wrap gap-2">
        <StateChip label="Profile" value={selectedProfile?.name ?? null} />
        <StateChip label="Amount" value={amountValid ? `₹${formatLakhs(amountLakhs)}L` : null} />
        <StateChip label="Duration" value={selectedBand?.label ?? null} />
        <StateChip label="Risk" value={riskAppetiteKey ? RISK_LABELS[riskAppetiteKey] : null} />
      </div>

      {error && (
        <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
          {error}
        </p>
      )}

      {loadingStatics ? (
        <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">Loading…</p>
      ) : (
        <>
          {profileId === "" && allDrafts.length > 0 && (
            <div className="mt-5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
              <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                Continue a previous draft?
              </p>
              <div className="mt-2 space-y-2">
                {allDrafts.map((d) => (
                  <button
                    key={d.investor_profile_id}
                    type="button"
                    onClick={() => handleContinueDraft(d)}
                    className="block w-full rounded-lg border border-sky-200 bg-sky-50 p-3 text-left text-xs hover:bg-sky-100 dark:border-sky-900 dark:bg-sky-950/30 dark:hover:bg-sky-900/40"
                  >
                    <span className="font-medium text-sky-800 dark:text-sky-300">{d.profile_name}</span>{" "}
                    <span className="text-sky-700 dark:text-sky-400">
                      — ₹{d.amount_lakhs}L
                      {d.duration_band_key &&
                        ` · ${bands.find((b) => b.key === d.duration_band_key)?.label ?? d.duration_band_key}`}
                      {d.risk_appetite && ` · ${RISK_LABELS[d.risk_appetite]}`} (updated{" "}
                      {new Date(d.updated_at).toLocaleDateString()})
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mt-5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
            <label className="block max-w-sm">
              <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                Select your profile
              </span>
              <select
                value={profileId}
                onChange={(e) => handleProfileChange(e.target.value ? Number(e.target.value) : "")}
                className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                <option value="">Select a profile…</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {profiles.length === 0 && (
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                No profiles yet —{" "}
                <Link href="/profile" className="underline">
                  add one on the Profile page
                </Link>
                .
              </p>
            )}

            {draft && !draftDismissed && (
              <div className="mt-3 max-w-sm rounded-lg border border-sky-200 bg-sky-50 p-3 text-xs dark:border-sky-900 dark:bg-sky-950/30">
                <p className="font-medium text-sky-800 dark:text-sky-300">
                  Resume where you left off ({new Date(draft.updated_at).toLocaleDateString()})?
                </p>
                <p className="mt-1 text-sky-700 dark:text-sky-400">
                  ₹{draft.amount_lakhs}L
                  {draft.duration_band_key &&
                    ` · ${bands.find((b) => b.key === draft.duration_band_key)?.label ?? draft.duration_band_key}`}
                  {draft.risk_appetite && ` · ${RISK_LABELS[draft.risk_appetite]}`}
                </p>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={handleResumeDraft}
                    className="rounded-md bg-sky-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500"
                  >
                    Resume
                  </button>
                  <button
                    type="button"
                    onClick={() => setDraftDismissed(true)}
                    className="rounded-md border border-sky-300 px-2.5 py-1 text-xs font-medium text-sky-700 hover:bg-sky-100 dark:border-sky-700 dark:text-sky-300 dark:hover:bg-sky-900/40"
                  >
                    Start fresh
                  </button>
                </div>
              </div>
            )}

            {profileId !== "" && (
              <label className="mt-4 block max-w-sm">
                <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                  Amount to invest (Rs Lakhs)
                </span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={amountInput}
                  onChange={(e) => handleAmountChange(e.target.value)}
                  placeholder="e.g. 5"
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </label>
            )}
          </div>

          {amountValid && (
            <div className="mt-5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
              <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                Do you have a duration in mind for this investment?
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {bands.map((b) => (
                  <button
                    key={b.key}
                    type="button"
                    onClick={() => pickDuration(b.key)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                      durationKey === b.key
                        ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                        : "border-zinc-300 text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
                    }`}
                  >
                    {b.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setNotSureOpen((s) => !s)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                    notSureOpen
                      ? "border-sky-600 bg-sky-50 text-sky-700 dark:border-sky-500 dark:bg-sky-950/40 dark:text-sky-300"
                      : "border-zinc-300 text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
                  }`}
                >
                  Not sure
                </button>
              </div>

              {notSureOpen && (
                <div className="mt-3 space-y-2 rounded-lg border border-sky-200 bg-sky-50 p-3 dark:border-sky-900 dark:bg-sky-950/30">
                  <p className="text-xs font-medium text-sky-800 dark:text-sky-300">
                    Which sounds more like you?
                  </p>
                  {NOT_SURE_PROMPTS.map((q) => (
                    <button
                      key={q.targetKey}
                      type="button"
                      onClick={() => pickDuration(q.targetKey)}
                      className="block w-full rounded-lg border border-sky-300 bg-white px-3 py-2 text-left text-xs text-sky-900 hover:bg-sky-100 dark:border-sky-700 dark:bg-sky-950/40 dark:text-sky-100 dark:hover:bg-sky-900/40"
                    >
                      {q.text}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {amountValid && selectedBand && figures && (
            <div className="mt-5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
              <p className="text-sm text-zinc-700 dark:text-zinc-300">
                You currently have this ₹{formatLakhs(amountLakhs)}L sitting in savings, earning{" "}
                {figures.savings_rate_pct}% and no hassle. It will become{" "}
                <span className="font-semibold text-zinc-900 dark:text-zinc-50">
                  ₹{formatLakhs(figures.base_return_lakhs)}L
                </span>{" "}
                over {selectedBand.months} months. You can potentially earn higher via FDs or MFs.
              </p>

              <div className="mt-4">
                <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                  Behind the scenes — figures used above
                </p>
                <div className="mt-2 grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                    <p className="text-xs font-medium text-zinc-500">Savings (baseline)</p>
                    <p className="mt-1 font-semibold text-zinc-900 dark:text-zinc-50">
                      {formatSigned(Number((figures.base_return_lakhs - amountLakhs).toFixed(2)))}
                    </p>
                    <p className="text-xs text-zinc-500">
                      ending value ₹{formatLakhs(figures.base_return_lakhs)}L at {figures.savings_rate_pct}%
                    </p>
                  </div>
                  <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                    <p className="text-xs font-medium text-zinc-500">Conservative (FD)</p>
                    <p className="mt-1 font-semibold text-zinc-900 dark:text-zinc-50">
                      {figures.conservative_gain_lakhs !== null
                        ? formatSigned(figures.conservative_gain_lakhs)
                        : "—"}
                    </p>
                    <p className="text-xs text-zinc-500">
                      gain vs. savings ({figures.savings_rate_pct}%)
                    </p>
                    <p className="text-xs text-zinc-500">
                      ending value{" "}
                      {figures.conservative_value_lakhs !== null
                        ? `₹${formatLakhs(figures.conservative_value_lakhs)}L`
                        : "—"}
                    </p>
                  </div>
                  <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                    <p className="text-xs font-medium text-zinc-500">Moderate</p>
                    <p className="mt-1 font-semibold text-zinc-900 dark:text-zinc-50">
                      {figures.moderate_gain_lakhs !== null ? formatSigned(figures.moderate_gain_lakhs) : "—"}
                      {" / "}
                      {figures.moderate_loss_lakhs !== null ? formatSigned(figures.moderate_loss_lakhs) : "—"}
                    </p>
                    <p className="text-xs text-zinc-500">gain / loss vs. savings</p>
                    <p className="text-xs text-zinc-500">
                      ending value{" "}
                      {figures.moderate_best_value_lakhs !== null
                        ? `₹${formatLakhs(figures.moderate_best_value_lakhs)}L`
                        : "—"}
                      {" / "}
                      {figures.moderate_worst_value_lakhs !== null
                        ? `₹${formatLakhs(figures.moderate_worst_value_lakhs)}L`
                        : "—"}
                    </p>
                  </div>
                  <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                    <p className="text-xs font-medium text-zinc-500">
                      Aggressive ({figures.benchmark_fund_name ?? "equity"})
                    </p>
                    <p className="mt-1 font-semibold text-zinc-900 dark:text-zinc-50">
                      {figures.aggressive_gain_lakhs !== null
                        ? formatSigned(figures.aggressive_gain_lakhs)
                        : "—"}
                      {" / "}
                      {figures.aggressive_loss_lakhs !== null
                        ? formatSigned(figures.aggressive_loss_lakhs)
                        : "—"}
                    </p>
                    <p className="text-xs text-zinc-500">gain / loss vs. savings</p>
                    <p className="text-xs text-zinc-500">
                      ending value{" "}
                      {figures.aggressive_best_value_lakhs !== null
                        ? `₹${formatLakhs(figures.aggressive_best_value_lakhs)}L`
                        : "—"}
                      {" / "}
                      {figures.aggressive_worst_value_lakhs !== null
                        ? `₹${formatLakhs(figures.aggressive_worst_value_lakhs)}L`
                        : "—"}
                    </p>
                  </div>
                </div>
              </div>

              <p className="mt-4 text-sm font-medium text-zinc-800 dark:text-zinc-200">
                Figuring out your risk appetite now. Which of these scenarios best match your goals?
              </p>
              <div className="mt-3 space-y-2">
                <RiskOptionCard
                  index={1}
                  label="Conservative"
                  selected={riskAppetiteKey === "conservative"}
                  disabled={figures.conservative_gain_lakhs === null}
                  onClick={() => pickRisk("conservative")}
                  text={
                    figures.conservative_gain_lakhs !== null
                      ? `I'm fine with earning an additional Rs ${formatLakhs(
                          figures.conservative_gain_lakhs
                        )} lakhs over savings, as long as gains are assured and the firm won't go bust.`
                      : "Not enough FD rate data for this duration."
                  }
                />
                <RiskOptionCard
                  index={2}
                  label="Moderate"
                  selected={riskAppetiteKey === "moderate"}
                  disabled={figures.moderate_gain_lakhs === null || figures.moderate_worst_value_lakhs === null}
                  onClick={() => pickRisk("moderate")}
                  text={
                    figures.moderate_gain_lakhs !== null && figures.moderate_worst_value_lakhs !== null
                      ? `Need an additional Rs ${formatLakhs(
                          figures.moderate_gain_lakhs
                        )} lakhs over savings, but I understand that my principal may become only Rs ${formatLakhs(
                          figures.moderate_worst_value_lakhs
                        )} lakhs as well.`
                      : "Not enough data for this duration."
                  }
                />
                <RiskOptionCard
                  index={3}
                  label="Aggressive"
                  selected={riskAppetiteKey === "aggressive"}
                  disabled={figures.aggressive_gain_lakhs === null || figures.aggressive_worst_value_lakhs === null}
                  onClick={() => pickRisk("aggressive")}
                  text={
                    figures.aggressive_gain_lakhs !== null && figures.aggressive_worst_value_lakhs !== null
                      ? `Need much more -- at least Rs ${formatLakhs(
                          figures.aggressive_gain_lakhs
                        )} lakhs over savings, ok to risk my principal becoming just Rs ${formatLakhs(
                          figures.aggressive_worst_value_lakhs
                        )} lakhs.`
                      : "Not enough data for this duration."
                  }
                />
              </div>
              {(principalNote(figures.moderate_worst_value_lakhs, amountLakhs) ||
                principalNote(figures.aggressive_worst_value_lakhs, amountLakhs)) && (
                <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
                  {principalNote(figures.aggressive_worst_value_lakhs, amountLakhs) ??
                    principalNote(figures.moderate_worst_value_lakhs, amountLakhs)}
                </p>
              )}
            </div>
          )}

          {riskAppetiteKey !== "" && fdInScope(riskAppetiteKey) && selectedBand && (
            <div className="mt-5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
              {fdOptionsLoading ? (
                <p className="text-sm text-zinc-500 dark:text-zinc-400">Loading FD options…</p>
              ) : fdOptions ? (
                <>
                  {!fdOptions.has_my_banks ? (
                    <p className="text-sm text-zinc-700 dark:text-zinc-300">
                      You haven&apos;t set a preferred bank yet —{" "}
                      <Link href="/profile" className="underline">
                        add one on the Profile page
                      </Link>{" "}
                      to see how it compares.
                    </p>
                  ) : (
                    (() => {
                      const myRows = fdOptions.rows.filter((r) => r.is_preferred);
                      const best = myRows.reduce<FdOptionRow | null>(
                        (acc, r) => (acc === null || r.amount_lakhs > acc.amount_lakhs ? r : acc),
                        null
                      );
                      return (
                        <p className="text-sm text-zinc-700 dark:text-zinc-300">
                          {best ? (
                            <>
                              Your bank&apos;s FD gives{" "}
                              <span className="font-semibold text-zinc-900 dark:text-zinc-50">
                                ₹{formatLakhs(best.amount_lakhs)}L
                              </span>{" "}
                              after {selectedBand.label}.{" "}
                            </>
                          ) : null}
                          Other &quot;safe&quot; banks and NBFCs offer higher returns, but choosing a new
                          firm can be a painful process — new app downloads, registrations and learning
                          curve, digital KYC, incessant calls from the app&apos;s teams, multi-app tracking
                          of portfolio and tax statements, and some more. How comfortable are you with
                          undergoing these?
                        </p>
                      );
                    })()
                  )}
                  <div className="mt-3 space-y-2">
                    <button
                      type="button"
                      onClick={() => setFdConvenienceKey("own_only")}
                      className={`block w-full rounded-lg border p-3 text-left text-sm ${
                        fdConvenienceKey === "own_only"
                          ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                          : "border-zinc-300 text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900"
                      }`}
                    >
                      1. I&apos;ll use my bank(s) only
                    </button>
                    <button
                      type="button"
                      onClick={() => setFdConvenienceKey("open_to_explore")}
                      className={`block w-full rounded-lg border p-3 text-left text-sm ${
                        fdConvenienceKey === "open_to_explore"
                          ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                          : "border-zinc-300 text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900"
                      }`}
                    >
                      2. I&apos;m open to explore other FDs that offer higher rates.
                    </button>
                  </div>
                  {fdConvenienceKey !== "" && (
                    <FdOptionsTable
                      rows={
                        fdConvenienceKey === "own_only"
                          ? fdOptions.rows.filter((r) => r.is_mine)
                          : fdOptions.rows
                      }
                    />
                  )}
                </>
              ) : (
                <p className="text-sm text-zinc-500 dark:text-zinc-400">Not enough data to compare yet.</p>
              )}
            </div>
          )}

          {riskAppetiteKey !== "" && mfInScope(riskAppetiteKey) && selectedBand && (
            <div className="mt-5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
              {(() => {
                const categories = MF_CATEGORY_MAP[riskAppetiteKey][selectedBand.key];
                const categoryNames = categories.map((c) => MF_CATEGORY_LABELS[c]).join(" and ");
                return (
                  <>
                    <p className="text-sm text-zinc-700 dark:text-zinc-300">
                      Based on your {RISK_LABELS[riskAppetiteKey]} risk appetite and duration of{" "}
                      {selectedBand.label}, <span className="font-semibold">{categoryNames}</span> funds
                      are structured to fit your investment profile.
                    </p>
                    {profileId !== "" && (
                      <AskAgentButton
                        label="Ask Agent about these categories"
                        buildMessage={() =>
                          `For investor_profile_id=${profileId}, with a ${RISK_LABELS[riskAppetiteKey]} risk appetite ` +
                          `and an investment duration of ${selectedBand.label}, the qualifying mutual fund categories ` +
                          `are: ${categoryNames}. Call list_mf_universe to see the actual funds in these categories ` +
                          `(filter to these categories yourself), then explain what these categories and funds mean.`
                        }
                      />
                    )}
                    {categories.map((c) => (
                      <MfCategoryFundList key={c} category={c} funds={mfUniverse} heldFundIds={heldFundIds} />
                    ))}
                  </>
                );
              })()}
            </div>
          )}

        </>
      )}
      </div>

      {profileId !== "" && (
        <div className="mt-10 rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-950">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Further Actions</h2>

          <div className="mt-4">
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                disabled={analyzingPortfolio}
                onClick={() => void handleAnalyzePortfolio()}
                className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900"
              >
                {analyzingPortfolio ? "Analyzing…" : "Analyse my Portfolio"}
              </button>
              {portfolioAnalysis && (
                <button
                  type="button"
                  disabled={portfolioAskAgent.state.status === "streaming"}
                  onClick={() =>
                    void portfolioAskAgent.ask(
                      `Interpret the portfolio analysis results for investor_profile_id=${profileId}. Call ` +
                        `analyze_portfolio_return, analyze_category_breakdown, analyze_direct_vs_regular, and ` +
                        `analyze_benchmark_comparison to see the actual numbers, then explain what they mean.`
                    )
                  }
                  className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900"
                >
                  {portfolioAskAgent.state.status === "streaming" ? "Asking…" : "Ask Agent to interpret"}
                </button>
              )}
            </div>

            {portfolioAnalysisError && (
              <p className="mt-2 text-xs text-red-700 dark:text-red-400">{portfolioAnalysisError}</p>
            )}

            {portfolioAnalysis && (
              <div className="mt-3 space-y-2 rounded-lg border border-zinc-200 p-3 text-xs dark:border-zinc-800">
                <p className="text-zinc-700 dark:text-zinc-300">
                  Invested ₹{portfolioAnalysis.portfolioReturn.total_invested_value.toFixed(2)}L · Current ₹
                  {portfolioAnalysis.portfolioReturn.total_current_value.toFixed(2)}L · Absolute return{" "}
                  {portfolioAnalysis.portfolioReturn.absolute_return_pct !== null
                    ? `${portfolioAnalysis.portfolioReturn.absolute_return_pct.toFixed(2)}%`
                    : "—"}{" "}
                  · Annualized (proxy){" "}
                  {portfolioAnalysis.portfolioReturn.proxy_annualized_return_pct !== null
                    ? `${portfolioAnalysis.portfolioReturn.proxy_annualized_return_pct.toFixed(2)}%`
                    : "—"}
                </p>
                <p className="text-zinc-700 dark:text-zinc-300">
                  Equity ₹{portfolioAnalysis.categoryBreakdown.equity_current_value.toFixed(2)}L (
                  {portfolioAnalysis.categoryBreakdown.equity_pct ?? "—"}%) · Hybrid ₹
                  {portfolioAnalysis.categoryBreakdown.hybrid_current_value.toFixed(2)}L (
                  {portfolioAnalysis.categoryBreakdown.hybrid_pct ?? "—"}%) · Fixed Income ₹
                  {portfolioAnalysis.categoryBreakdown.fixed_income_current_value.toFixed(2)}L (
                  {portfolioAnalysis.categoryBreakdown.fixed_income_pct ?? "—"}%)
                </p>
                <p className="text-zinc-700 dark:text-zinc-300">
                  {portfolioAnalysis.directVsRegular.direct_count} of{" "}
                  {portfolioAnalysis.directVsRegular.total_count} funds (₹
                  {portfolioAnalysis.directVsRegular.direct_current_value.toFixed(2)}L) in Direct plans, ₹
                  {portfolioAnalysis.directVsRegular.regular_current_value.toFixed(2)}L in Regular.
                </p>
                <p className="text-zinc-700 dark:text-zinc-300">
                  {portfolioAnalysis.benchmarkComparison.beating.length} beating benchmark (₹
                  {portfolioAnalysis.benchmarkComparison.beating_total_current_value.toFixed(2)}L),{" "}
                  {portfolioAnalysis.benchmarkComparison.lagging.length} lagging (₹
                  {portfolioAnalysis.benchmarkComparison.lagging_total_current_value.toFixed(2)}L)
                  {portfolioAnalysis.benchmarkComparison.excluded_count > 0 &&
                    ` (${portfolioAnalysis.benchmarkComparison.excluded_count} excluded)`}
                  .
                </p>
                <p className="text-zinc-500 dark:text-zinc-400">
                  For the full per-fund breakdown, see{" "}
                  <Link href="/profile" className="underline">
                    your Profile page
                  </Link>
                  .
                </p>
                <AskAgentReply state={portfolioAskAgent.state} />
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
