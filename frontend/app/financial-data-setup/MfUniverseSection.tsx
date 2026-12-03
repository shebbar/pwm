"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { CollapsibleSection } from "@/components/CollapsibleSection";
import {
  addMfUniverseFund,
  backfillMfUniverseFund,
  backfillMfUniverseRegularFund,
  bulkUploadMfUniverse,
  fetchMfUniverse,
  MF_CAP_SIZE_LABELS,
  MF_CATEGORY_LABELS,
  recomputeAllMfReturns,
  removeMfUniverseFund,
  updateMfUniverseFund,
  type MfCapSize,
  type MfCategory,
  type MfUniverseFund,
  type MfUniverseFundInput,
} from "@/lib/api";

const MF_CATEGORY_OPTIONS: MfCategory[] = ["equity", "fixed_income", "hybrid"];
const MF_CAP_SIZE_OPTIONS: MfCapSize[] = ["large", "mid", "small", "diversified"];

// Display order for the table, distinct from listMfUniverse's own
// (category, name) DB order -- Equity/Hybrid/Fixed Income rather than
// alphabetical category names, with each category's benchmark fund(s)
// pinned to the top of that category before the rest sort alphabetically.
const CATEGORY_DISPLAY_ORDER: Record<MfCategory, number> = {
  equity: 0,
  hybrid: 1,
  fixed_income: 2,
};

function sortFundsForDisplay(funds: MfUniverseFund[]): MfUniverseFund[] {
  return [...funds].sort((a, b) => {
    const categoryDiff = CATEGORY_DISPLAY_ORDER[a.category] - CATEGORY_DISPLAY_ORDER[b.category];
    if (categoryDiff !== 0) return categoryDiff;
    if (a.is_benchmark !== b.is_benchmark) return a.is_benchmark ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

// The 4 periods a user can rank by -- 1mo is deliberately excluded (too
// noisy/short a window to shortlist a fund by), even though it's still
// shown as its own column in the table.
type AnalysisPeriod = "6m" | "1y" | "3y" | "5y";
const ANALYSIS_PERIOD_FIELD: Record<AnalysisPeriod, "return_6m_pct" | "return_1y_pct" | "return_3y_pct" | "return_5y_pct"> = {
  "6m": "return_6m_pct",
  "1y": "return_1y_pct",
  "3y": "return_3y_pct",
  "5y": "return_5y_pct",
};
const ANALYSIS_PERIOD_LABELS: Record<AnalysisPeriod, string> = {
  "6m": "6mo",
  "1y": "1yr",
  "3y": "3yr",
  "5y": "5yr",
};
const ANALYSIS_PERIOD_OPTIONS: AnalysisPeriod[] = ["6m", "1y", "3y", "5y"];

// null (no NAV within tolerance of that period's lookback point) sorts
// last in a descending ranking, not first -- same "named gap, not
// silently forced to the top" treatment used everywhere else for a
// null return.
function returnSortValue(fund: MfUniverseFund, period: AnalysisPeriod): number {
  const raw = fund[ANALYSIS_PERIOD_FIELD[period]];
  return raw !== null ? Number(raw) : -Infinity;
}

type DisplayGroup = {
  category: MfCategory;
  subCategory: string | null;
  funds: MfUniverseFund[];
};

/** When a category is "analyzed" (its header's Analyze button was
 *  clicked), its rows re-sort by the globally-selected period (one
 *  period active at a time across the whole table, not a separate
 *  choice per category -- see the highlighted column in the header)
 *  instead of the default benchmark-first/alphabetical order. Equity
 *  further splits into sub_category peer groups -- a flat cross-
 *  category ranking would just be "every equity fund, then everything
 *  else" (equity structurally out-returns debt), which doesn't help
 *  shortlist *within* a specific style of fund -- ordered by that peer
 *  group's own best return first, so the strongest peer group surfaces
 *  before a weaker one. Fixed income and hybrid get one flat ranked
 *  list each instead: their sub-categories don't carry the same
 *  "genuinely different investing style" distinction that cap_size/
 *  sub_category does for equity. */
function buildDisplayGroups(
  funds: MfUniverseFund[],
  analyzedCategories: Set<MfCategory>,
  period: AnalysisPeriod
): DisplayGroup[] {
  const groups: DisplayGroup[] = [];
  for (const category of ["equity", "hybrid", "fixed_income"] as MfCategory[]) {
    const categoryFunds = funds.filter((f) => f.category === category);
    if (categoryFunds.length === 0) continue;

    if (!analyzedCategories.has(category)) {
      groups.push({ category, subCategory: null, funds: categoryFunds });
      continue;
    }

    if (category === "equity") {
      const bySubCategory = new Map<string, MfUniverseFund[]>();
      for (const f of categoryFunds) {
        const list = bySubCategory.get(f.sub_category) ?? [];
        list.push(f);
        bySubCategory.set(f.sub_category, list);
      }
      const subGroups = Array.from(bySubCategory.entries()).map(([subCategory, list]) => ({
        subCategory,
        funds: [...list].sort((a, b) => returnSortValue(b, period) - returnSortValue(a, period)),
      }));
      subGroups.sort((a, b) => returnSortValue(b.funds[0], period) - returnSortValue(a.funds[0], period));
      for (const sg of subGroups) {
        groups.push({ category, subCategory: sg.subCategory, funds: sg.funds });
      }
    } else {
      groups.push({
        category,
        subCategory: null,
        funds: [...categoryFunds].sort((a, b) => returnSortValue(b, period) - returnSortValue(a, period)),
      });
    }
  }
  return groups;
}

// There's no scheduler in this app -- NAV data is only as fresh as the
// last time someone clicked "Backfill NAVs" for a fund, or clicked
// "Refresh now" on the MF data source (which updates every curated fund
// in one go via AMFI's daily feed -- see design_considerations.md's
// cadence discussion). 30 days, not a per-fund configurable cadence like
// FD sources have, since there's no per-fund fetch config here to attach
// one to -- same spirit as BanksSection's staleness coloring, applied
// with a fixed threshold.
const STALE_AFTER_DAYS = 30;

function daysSince(dateStr: string | null): number | null {
  if (!dateStr) return null;
  const diffMs = Date.now() - new Date(dateStr).getTime();
  return Math.floor(diffMs / (1000 * 60 * 60 * 24));
}

function fmtPct(value: string | null): string {
  return value === null ? "—" : `${Number(value).toFixed(2)}%`;
}

// A return column is null exactly when recomputeMfReturns (data.ts)
// couldn't find a NAV within NAV_DATE_TOLERANCE_DAYS (10 days) of that
// period's lookback target -- a real gap, not a holiday. Surfacing that
// reason here, on the null cell itself, is a more targeted signal than
// a separate "scan the whole history for any gap" check would be: most
// gaps never land near one of the 5 fixed lookback points and so never
// affect a return at all, making a generic scanner noisy by comparison.
const RETURN_GAP_HINT = "No NAV within 10 days of this lookback point -- try Backfill NAVs.";

function returnTooltip(baseLabel: string | null, value: string | null): string | undefined {
  if (value === null) return baseLabel ? `${baseLabel}. ${RETURN_GAP_HINT}` : RETURN_GAP_HINT;
  return baseLabel ?? undefined;
}

// Columns a human actually curates by hand -- excludes is_benchmark (set
// via the single-fund form only, not this bulk path) and the computed
// return columns (filled by a future refresh job). Kept in one place so
// the downloadable template and the upload parser can't drift apart.
const CSV_COLUMNS = [
  "scheme_code",
  "isin",
  "name",
  "amc_name",
  "category",
  "sub_category",
  "cap_size",
  "expense_ratio_pct",
] as const;

const CSV_TEMPLATE = [
  CSV_COLUMNS.join(","),
  '120503,INF209K01157,"Example Large Cap Fund Direct Growth",Example AMC,equity,Large Cap Fund,large,0.45',
  '120603,,"Example Short Duration Fund Direct Growth",Example AMC,fixed_income,Short Duration Fund,,0.30',
].join("\n");

function downloadCsvTemplate() {
  const blob = new Blob([CSV_TEMPLATE], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "mf_universe_template.csv";
  a.click();
  URL.revokeObjectURL(url);
}

/** Minimal RFC4180-ish line splitter -- handles quoted fields (so a fund
 *  name containing a comma doesn't break column alignment) and doubled
 *  "" as an escaped quote. Not a general CSV library: this only ever
 *  needs to read the fixed template above, not arbitrary external files. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((cell) => cell.trim().length > 0)) rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim().length > 0)) rows.push(row);
  }
  return rows;
}

function csvRowsToFundInputs(rows: string[][]): Omit<MfUniverseFundInput, "is_benchmark">[] {
  if (rows.length === 0) throw new Error("CSV file is empty.");
  const header = rows[0].map((h) => h.trim());
  const missing = CSV_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length > 0) {
    throw new Error(`CSV is missing column(s): ${missing.join(", ")}`);
  }
  const colIndex = (name: string) => header.indexOf(name);

  return rows.slice(1).map((cells, i) => {
    const get = (name: string) => (cells[colIndex(name)] ?? "").trim();
    const rowNum = i + 2; // +1 for header, +1 for 1-indexing
    const category = get("category");
    if (!["equity", "fixed_income", "hybrid"].includes(category)) {
      throw new Error(`Row ${rowNum}: invalid category "${category}"`);
    }
    const capSizeRaw = get("cap_size");
    if (capSizeRaw && !["large", "mid", "small", "diversified"].includes(capSizeRaw)) {
      throw new Error(`Row ${rowNum}: invalid cap_size "${capSizeRaw}"`);
    }
    const expenseRaw = get("expense_ratio_pct");
    const schemeCode = get("scheme_code");
    const name = get("name");
    const amcName = get("amc_name");
    const subCategory = get("sub_category");
    if (!schemeCode || !name || !amcName || !subCategory) {
      throw new Error(`Row ${rowNum}: scheme_code, name, amc_name, and sub_category are required`);
    }
    return {
      scheme_code: schemeCode,
      regular_scheme_code: null,
      isin: get("isin") || null,
      name,
      amc_name: amcName,
      category: category as MfCategory,
      sub_category: subCategory,
      cap_size: (capSizeRaw || null) as MfCapSize | null,
      expense_ratio_pct: expenseRaw ? Number(expenseRaw) : null,
    };
  });
}

function emptyFundForm(): MfUniverseFundInput {
  return {
    scheme_code: "",
    regular_scheme_code: null,
    isin: null,
    name: "",
    amc_name: "",
    category: "equity",
    sub_category: "",
    cap_size: null,
    expense_ratio_pct: null,
    is_benchmark: false,
  };
}

// Shared by both the table header and FundRow's cells, so the
// highlighted column always matches between them.
const HIGHLIGHTED_COLUMN_CLASS = "bg-amber-50 dark:bg-amber-950/30";

function FundRow({
  fund,
  analysisPeriod,
  onSave,
  onRemove,
  onBackfill,
  backfilling,
  onBackfillRegular,
  backfillingRegular,
}: {
  fund: MfUniverseFund;
  analysisPeriod: AnalysisPeriod;
  onSave: (id: number, input: MfUniverseFundInput) => Promise<void>;
  onRemove: (id: number) => void;
  onBackfill: (id: number) => void;
  backfilling: boolean;
  onBackfillRegular: (id: number) => void;
  backfillingRegular: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<MfUniverseFundInput>({
    scheme_code: fund.scheme_code,
    regular_scheme_code: fund.regular_scheme_code,
    isin: fund.isin,
    name: fund.name,
    amc_name: fund.amc_name,
    category: fund.category,
    sub_category: fund.sub_category,
    cap_size: fund.cap_size,
    expense_ratio_pct: fund.expense_ratio_pct !== null ? Number(fund.expense_ratio_pct) : null,
    is_benchmark: fund.is_benchmark,
  });

  const resetForm = () =>
    setForm({
      scheme_code: fund.scheme_code,
      regular_scheme_code: fund.regular_scheme_code,
      isin: fund.isin,
      name: fund.name,
      amc_name: fund.amc_name,
      category: fund.category,
      sub_category: fund.sub_category,
      cap_size: fund.cap_size,
      expense_ratio_pct: fund.expense_ratio_pct !== null ? Number(fund.expense_ratio_pct) : null,
      is_benchmark: fund.is_benchmark,
    });

  if (!editing) {
    return (
      <tr>
        <td className="px-3 py-2">
          {fund.name}
          {fund.is_benchmark && (
            <span className="ml-2 rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-medium text-sky-800 dark:bg-sky-950/50 dark:text-sky-300">
              Benchmark
            </span>
          )}
        </td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">{fund.scheme_code}</td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">
          {MF_CATEGORY_LABELS[fund.category]}
        </td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">{fund.sub_category}</td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">
          {fund.cap_size ? MF_CAP_SIZE_LABELS[fund.cap_size] : "—"}
        </td>
        <td
          className={`px-3 py-2 text-xs text-zinc-500 dark:text-zinc-400 ${
            analysisPeriod === "5y" ? HIGHLIGHTED_COLUMN_CLASS : ""
          }`}
          title={returnTooltip("Annualized (CAGR)", fund.return_5y_pct)}
        >
          {fmtPct(fund.return_5y_pct)}
        </td>
        <td
          className={`px-3 py-2 text-xs text-zinc-500 dark:text-zinc-400 ${
            analysisPeriod === "3y" ? HIGHLIGHTED_COLUMN_CLASS : ""
          }`}
          title={returnTooltip("Annualized (CAGR)", fund.return_3y_pct)}
        >
          {fmtPct(fund.return_3y_pct)}
        </td>
        <td
          className={`px-3 py-2 text-xs text-zinc-500 dark:text-zinc-400 ${
            analysisPeriod === "1y" ? HIGHLIGHTED_COLUMN_CLASS : ""
          }`}
          title={returnTooltip(null, fund.return_1y_pct)}
        >
          {fmtPct(fund.return_1y_pct)}
        </td>
        <td
          className={`px-3 py-2 text-xs text-zinc-500 dark:text-zinc-400 ${
            analysisPeriod === "6m" ? HIGHLIGHTED_COLUMN_CLASS : ""
          }`}
          title={returnTooltip(null, fund.return_6m_pct)}
        >
          {fmtPct(fund.return_6m_pct)}
        </td>
        <td
          className="px-3 py-2 text-xs text-zinc-500 dark:text-zinc-400"
          title={returnTooltip("1-month trailing", fund.latest_return_pct)}
        >
          {fmtPct(fund.latest_return_pct)}
        </td>
        <td
          className={`px-3 py-2 text-xs ${
            daysSince(fund.last_refreshed_date) === null || daysSince(fund.last_refreshed_date)! >= STALE_AFTER_DAYS
              ? "text-amber-700 dark:text-amber-400"
              : "text-zinc-500 dark:text-zinc-400"
          }`}
        >
          {fund.last_refreshed_date ?? "Not backfilled"}
        </td>
        <td className="px-3 py-2 text-right">
          <button
            type="button"
            disabled={backfilling}
            onClick={() => onBackfill(fund.id)}
            className="px-2 py-1 text-xs font-medium text-amber-700 hover:underline disabled:opacity-60 dark:text-amber-400"
          >
            {backfilling ? "Backfilling…" : "Backfill NAVs"}
          </button>
          {fund.regular_scheme_code && (
            <button
              type="button"
              disabled={backfillingRegular}
              onClick={() => onBackfillRegular(fund.id)}
              title="Backfills this fund's Regular-plan NAV series, so a Regular holding of this fund gets an accurate current_value instead of the Direct NAV."
              className="ml-2 px-2 py-1 text-xs font-medium text-amber-700 hover:underline disabled:opacity-60 dark:text-amber-400"
            >
              {backfillingRegular ? "Backfilling…" : "Backfill Regular NAVs"}
            </button>
          )}
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="ml-2 px-2 py-1 text-xs font-medium text-zinc-600 hover:underline dark:text-zinc-400"
          >
            Edit
          </button>
          <button
            type="button"
            onClick={() => onRemove(fund.id)}
            className="ml-2 px-2 py-1 text-xs font-medium text-red-700 hover:underline dark:text-red-400"
          >
            Remove
          </button>
        </td>
      </tr>
    );
  }

  return (
    <tr>
      <td className="px-3 py-2" colSpan={12}>
        <div className="grid gap-2 sm:grid-cols-4">
          <input
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            placeholder="Name"
            className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
          <input
            value={form.scheme_code}
            onChange={(e) => setForm((f) => ({ ...f, scheme_code: e.target.value }))}
            placeholder="Scheme code (Direct)"
            className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
          <input
            value={form.regular_scheme_code ?? ""}
            onChange={(e) => setForm((f) => ({ ...f, regular_scheme_code: e.target.value || null }))}
            placeholder="Scheme code (Regular, optional)"
            title="Only needed if a real holding is Regular -- lets Backfill Regular NAVs fix that holding's current_value."
            className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
          <input
            value={form.isin ?? ""}
            onChange={(e) => setForm((f) => ({ ...f, isin: e.target.value || null }))}
            placeholder="ISIN (optional)"
            className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
          <input
            value={form.amc_name}
            onChange={(e) => setForm((f) => ({ ...f, amc_name: e.target.value }))}
            placeholder="AMC name"
            className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
          <select
            value={form.category}
            onChange={(e) => setForm((f) => ({ ...f, category: e.target.value as MfCategory }))}
            className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          >
            {MF_CATEGORY_OPTIONS.map((c) => (
              <option key={c} value={c}>
                {MF_CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
          <input
            value={form.sub_category}
            onChange={(e) => setForm((f) => ({ ...f, sub_category: e.target.value }))}
            placeholder="Sub-category (SEBI scheme type)"
            className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
          <select
            value={form.cap_size ?? ""}
            onChange={(e) => setForm((f) => ({ ...f, cap_size: (e.target.value || null) as MfCapSize | null }))}
            className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          >
            <option value="">Cap size: n/a</option>
            {MF_CAP_SIZE_OPTIONS.map((c) => (
              <option key={c} value={c}>
                {MF_CAP_SIZE_LABELS[c]}
              </option>
            ))}
          </select>
          <input
            type="number"
            step="0.01"
            value={form.expense_ratio_pct ?? ""}
            onChange={(e) =>
              setForm((f) => ({ ...f, expense_ratio_pct: e.target.value ? Number(e.target.value) : null }))
            }
            placeholder="Expense ratio %"
            className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
          <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={form.is_benchmark}
              onChange={(e) => setForm((f) => ({ ...f, is_benchmark: e.target.checked }))}
            />
            Benchmark fund
          </label>
        </div>
        <div className="mt-2">
          <button
            type="button"
            onClick={async () => {
              await onSave(fund.id, form);
              setEditing(false);
            }}
            className="px-2 py-1 text-xs font-medium text-zinc-900 hover:underline dark:text-zinc-100"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => {
              resetForm();
              setEditing(false);
            }}
            className="ml-2 px-2 py-1 text-xs font-medium text-zinc-500 hover:underline dark:text-zinc-400"
          >
            Cancel
          </button>
        </div>
      </td>
    </tr>
  );
}

export function MfUniverseSection() {
  const [funds, setFunds] = useState<MfUniverseFund[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [uploadResult, setUploadResult] = useState<string | null>(null);

  const [form, setForm] = useState<MfUniverseFundInput>(emptyFundForm());
  const [adding, setAdding] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [backfillingId, setBackfillingId] = useState<number | null>(null);
  const [backfillingRegularId, setBackfillingRegularId] = useState<number | null>(null);
  const [recomputingAll, setRecomputingAll] = useState(false);
  const [collapsedCategories, setCollapsedCategories] = useState<Set<MfCategory>>(new Set());
  const [analyzedCategories, setAnalyzedCategories] = useState<Set<MfCategory>>(new Set());
  const [analysisPeriod, setAnalysisPeriod] = useState<AnalysisPeriod>("3y");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const toggleCategory = (category: MfCategory) => {
    setCollapsedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(category)) {
        next.delete(category);
      } else {
        next.add(category);
      }
      return next;
    });
  };

  const toggleAnalyzeCategory = (category: MfCategory) => {
    setAnalyzedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(category)) {
        next.delete(category);
      } else {
        next.add(category);
      }
      return next;
    });
  };

  const load = useCallback(async () => {
    try {
      setFunds(sortFundsForDisplay(await fetchMfUniverse()));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load funds");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAddFund = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdding(true);
    setError(null);
    try {
      await addMfUniverseFund(form);
      setForm(emptyFundForm());
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Add fund failed");
    } finally {
      setAdding(false);
    }
  };

  const handleSaveFund = async (id: number, input: MfUniverseFundInput) => {
    setError(null);
    try {
      await updateMfUniverseFund(id, input);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Update failed");
    }
  };

  const handleRemoveFund = async (id: number) => {
    setError(null);
    try {
      await removeMfUniverseFund(id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Remove failed");
    }
  };

  const handleBackfill = async (id: number) => {
    setError(null);
    setUploadResult(null);
    setBackfillingId(id);
    try {
      const { fetched, inserted } = await backfillMfUniverseFund(id);
      setUploadResult(`Fetched ${fetched} NAV${fetched === 1 ? "" : "s"}, inserted ${inserted} new row${inserted === 1 ? "" : "s"}.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Backfill failed");
    } finally {
      setBackfillingId(null);
    }
  };

  const handleBackfillRegular = async (id: number) => {
    setError(null);
    setUploadResult(null);
    setBackfillingRegularId(id);
    try {
      const { fetched, inserted } = await backfillMfUniverseRegularFund(id);
      setUploadResult(`Fetched ${fetched} Regular NAV${fetched === 1 ? "" : "s"}, inserted ${inserted} new row${inserted === 1 ? "" : "s"}.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Backfill (Regular) failed");
    } finally {
      setBackfillingRegularId(null);
    }
  };

  const handleRecomputeAll = async () => {
    setError(null);
    setUploadResult(null);
    setRecomputingAll(true);
    try {
      const count = await recomputeAllMfReturns();
      setUploadResult(`Recomputed returns for ${count} fund${count === 1 ? "" : "s"}.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Recompute returns failed");
    } finally {
      setRecomputingAll(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setError(null);
    setUploadResult(null);
    try {
      const text = await file.text();
      const rows = csvRowsToFundInputs(parseCsv(text));
      const count = await bulkUploadMfUniverse(rows);
      setUploadResult(`Uploaded ${count} fund${count === 1 ? "" : "s"}.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "CSV upload failed");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  if (loading) {
    return (
      <section>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">MF universe</h2>
        <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">Loading…</p>
      </section>
    );
  }

  const fundCountByCategory = funds.reduce(
    (counts, f) => ({ ...counts, [f.category]: (counts[f.category] ?? 0) + 1 }),
    {} as Partial<Record<MfCategory, number>>
  );

  return (
    <section>
      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
          {error}
        </p>
      )}

      <CollapsibleSection
        title="MF universe"
        description="The curated mutual fund catalog -- Direct-plan only. Add a benchmark fund individually below (Nifty 50 / Midcap 150 / Smallcap 250 / Nifty 500 / etc.), or bulk-upload the rest via CSV."
      >
        <div className="flex items-center justify-end gap-3">
          <label className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400">
            Analyze by
            <select
              value={analysisPeriod}
              onChange={(e) => setAnalysisPeriod(e.target.value as AnalysisPeriod)}
              title="Which column each category's Analyze button ranks by -- that column is highlighted below."
              className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            >
              {ANALYSIS_PERIOD_OPTIONS.map((p) => (
                <option key={p} value={p}>
                  {ANALYSIS_PERIOD_LABELS[p]}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={recomputingAll}
            onClick={handleRecomputeAll}
            title="Recalculates every fund's return columns from NAV data already on file -- doesn't fetch anything new. Use Backfill NAVs per-fund to pull fresh NAVs first."
            className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900"
          >
            {recomputingAll ? "Recomputing…" : "Recompute all returns"}
          </button>
        </div>

        <div className="mt-2 overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
          <table className="min-w-full divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
            <thead className="bg-zinc-50 dark:bg-zinc-900/50">
              <tr>
                <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">Name</th>
                <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                  Scheme code
                </th>
                <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                  Category
                </th>
                <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                  Sub-category
                </th>
                <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                  Cap size
                </th>
                <th
                  className={`px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400 ${
                    analysisPeriod === "5y" ? HIGHLIGHTED_COLUMN_CLASS : ""
                  }`}
                  title="Annualized (CAGR)"
                >
                  5yr
                </th>
                <th
                  className={`px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400 ${
                    analysisPeriod === "3y" ? HIGHLIGHTED_COLUMN_CLASS : ""
                  }`}
                  title="Annualized (CAGR)"
                >
                  3yr
                </th>
                <th
                  className={`px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400 ${
                    analysisPeriod === "1y" ? HIGHLIGHTED_COLUMN_CLASS : ""
                  }`}
                >
                  1yr
                </th>
                <th
                  className={`px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400 ${
                    analysisPeriod === "6m" ? HIGHLIGHTED_COLUMN_CLASS : ""
                  }`}
                >
                  6mo
                </th>
                <th
                  className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400"
                  title="1-month trailing"
                >
                  1mo
                </th>
                <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                  NAV history
                </th>
                <th className="px-3 py-2 text-right font-medium text-zinc-600 dark:text-zinc-400" />
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 bg-white dark:divide-zinc-800 dark:bg-zinc-950">
              {funds.length === 0 && (
                <tr>
                  <td colSpan={12} className="px-3 py-4 text-center text-zinc-400 dark:text-zinc-500">
                    No funds yet.
                  </td>
                </tr>
              )}
              {buildDisplayGroups(funds, analyzedCategories, analysisPeriod).map((group, i, allGroups) => {
                const collapsed = collapsedCategories.has(group.category);
                const isFirstInCategory = i === 0 || allGroups[i - 1].category !== group.category;
                return (
                  <Fragment key={`${group.category}-${group.subCategory ?? "all"}`}>
                    {isFirstInCategory && (
                      <tr
                        onClick={() => toggleCategory(group.category)}
                        className="cursor-pointer select-none"
                      >
                        <td
                          colSpan={12}
                          className="bg-zinc-100 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800"
                        >
                          <div className="flex items-center justify-between">
                            <span>
                              {collapsed ? "▶" : "▼"} {MF_CATEGORY_LABELS[group.category]}
                            </span>
                            <div className="flex items-center gap-3">
                              <span>
                                {fundCountByCategory[group.category]} fund
                                {fundCountByCategory[group.category] === 1 ? "" : "s"}
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleAnalyzeCategory(group.category);
                                }}
                                title={`Ranks this category's funds by ${ANALYSIS_PERIOD_LABELS[analysisPeriod]} return (see "Analyze by" above) -- equity further split into sub-category peer groups, strongest peer group first.`}
                                className="rounded border border-zinc-400 px-2 py-0.5 text-[10px] font-medium normal-case text-zinc-700 hover:bg-zinc-200 dark:border-zinc-600 dark:text-zinc-300 dark:hover:bg-zinc-800"
                              >
                                {analyzedCategories.has(group.category) ? "Reset order" : "Analyze"}
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                    {!collapsed && group.subCategory !== null && (
                      <tr>
                        <td
                          colSpan={12}
                          className="bg-zinc-50 px-3 py-1 text-[11px] font-medium text-zinc-500 dark:bg-zinc-900/30 dark:text-zinc-400"
                        >
                          {group.subCategory}
                        </td>
                      </tr>
                    )}
                    {!collapsed &&
                      group.funds.map((f) => (
                        <FundRow
                          key={f.id}
                          fund={f}
                          analysisPeriod={analysisPeriod}
                          onSave={handleSaveFund}
                          onRemove={handleRemoveFund}
                          onBackfill={handleBackfill}
                          backfilling={backfillingId === f.id}
                          onBackfillRegular={handleBackfillRegular}
                          backfillingRegular={backfillingRegularId === f.id}
                        />
                      ))}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>

        <h3 className="mt-6 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Add a fund (use for benchmark funds)
        </h3>
        <form onSubmit={handleAddFund} className="mt-2 grid gap-3 sm:grid-cols-4 sm:items-end">
          <label className="block">
            <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Name</span>
            <input
              type="text"
              required
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
              Scheme code (Direct)
            </span>
            <input
              type="text"
              required
              value={form.scheme_code}
              onChange={(e) => setForm((f) => ({ ...f, scheme_code: e.target.value }))}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
              Scheme code (Regular, optional)
            </span>
            <input
              type="text"
              value={form.regular_scheme_code ?? ""}
              onChange={(e) => setForm((f) => ({ ...f, regular_scheme_code: e.target.value || null }))}
              title="Only needed if a real holding is Regular -- lets Backfill Regular NAVs fix that holding's current_value."
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
              ISIN (optional)
            </span>
            <input
              type="text"
              value={form.isin ?? ""}
              onChange={(e) => setForm((f) => ({ ...f, isin: e.target.value || null }))}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
              AMC name
            </span>
            <input
              type="text"
              required
              value={form.amc_name}
              onChange={(e) => setForm((f) => ({ ...f, amc_name: e.target.value }))}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
              Category
            </span>
            <select
              value={form.category}
              onChange={(e) => setForm((f) => ({ ...f, category: e.target.value as MfCategory }))}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            >
              {MF_CATEGORY_OPTIONS.map((c) => (
                <option key={c} value={c}>
                  {MF_CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
              Sub-category
            </span>
            <input
              type="text"
              required
              placeholder="e.g. Large Cap Fund"
              value={form.sub_category}
              onChange={(e) => setForm((f) => ({ ...f, sub_category: e.target.value }))}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
              Cap size
            </span>
            <select
              value={form.cap_size ?? ""}
              onChange={(e) =>
                setForm((f) => ({ ...f, cap_size: (e.target.value || null) as MfCapSize | null }))
              }
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            >
              <option value="">N/A</option>
              {MF_CAP_SIZE_OPTIONS.map((c) => (
                <option key={c} value={c}>
                  {MF_CAP_SIZE_LABELS[c]}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
              Expense ratio % (optional)
            </span>
            <input
              type="number"
              step="0.01"
              value={form.expense_ratio_pct ?? ""}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  expense_ratio_pct: e.target.value ? Number(e.target.value) : null,
                }))
              }
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
          </label>
          <label className="flex items-center gap-2 pb-2 text-sm text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={form.is_benchmark}
              onChange={(e) => setForm((f) => ({ ...f, is_benchmark: e.target.checked }))}
            />
            This is a benchmark fund
          </label>
          <button
            type="submit"
            disabled={adding}
            className="rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900 sm:col-span-4"
          >
            {adding ? "Adding…" : "+ Add fund"}
          </button>
        </form>

        <h3 className="mt-6 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Bulk upload via CSV
        </h3>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Required columns: scheme_code, name, amc_name, category (equity/fixed_income/hybrid),
          sub_category. Optional: isin, cap_size (large/mid/small/diversified), expense_ratio_pct.
          Re-uploading updates existing funds by scheme_code rather than duplicating them, and
          never touches benchmark status.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={downloadCsvTemplate}
            className="rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900"
          >
            Download CSV template
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            onChange={handleFileUpload}
            disabled={uploading}
            className="text-sm text-zinc-700 dark:text-zinc-300"
          />
          {uploading && <span className="text-xs text-zinc-500 dark:text-zinc-400">Uploading…</span>}
        </div>
        {uploadResult && (
          <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-400">{uploadResult}</p>
        )}
      </CollapsibleSection>
    </section>
  );
}
