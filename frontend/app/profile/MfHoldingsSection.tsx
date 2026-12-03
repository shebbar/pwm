"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { CollapsibleSection } from "@/components/CollapsibleSection";
import {
  addMfHolding,
  bulkUploadMfHoldings,
  fetchBenchmarkComparison,
  fetchCategoryBreakdown,
  fetchDirectVsRegular,
  fetchInvestorProfiles,
  fetchMfHoldingsForProfile,
  fetchMfUniverse,
  fetchPortfolioReturn,
  MF_CAP_SIZE_LABELS,
  MF_CATEGORY_LABELS,
  removeMfHolding,
  updateMfHolding,
  type BenchmarkComparisonResult,
  type CategoryBreakdown,
  type BenchmarkComparisonEntry,
  type DirectVsRegularSummary,
  type InvestorProfile,
  type MfCategory,
  type MfHolding,
  type MfHoldingInput,
  type MfUniverseFund,
  type PortfolioReturnSummary,
} from "@/lib/api";

// Same Equity/Hybrid/Fixed Income order as MfUniverseSection's own
// category grouping, for visual consistency between the two tables.
const CATEGORY_DISPLAY_ORDER: Record<MfCategory, number> = {
  equity: 0,
  hybrid: 1,
  fixed_income: 2,
};

function sortHoldingsForDisplay(holdings: MfHolding[]): MfHolding[] {
  return [...holdings].sort((a, b) => {
    const categoryDiff = CATEGORY_DISPLAY_ORDER[a.category] - CATEGORY_DISPLAY_ORDER[b.category];
    if (categoryDiff !== 0) return categoryDiff;
    return a.fund_name.localeCompare(b.fund_name);
  });
}

/** Category-level rollup for the group header -- total current_value
 *  (unknowns contribute 0, not excluded) and a proxy annualized return
 *  that's an invested-value-weighted average of each holding's own
 *  annualized_return_pct (holdings missing that value are excluded from
 *  both the numerator and denominator, not treated as 0). Not a real
 *  portfolio-level return any more than the per-holding number is --
 *  see computeAnnualizedReturnPct's caveat (data.ts). */
function summarizeCategory(
  holdings: MfHolding[]
): { totalInvestedValue: number; totalCurrentValue: number; proxyAnnualizedReturnPct: number | null } {
  const totalInvestedValue = holdings.reduce((sum, h) => sum + (h.invested_value !== null ? Number(h.invested_value) : 0), 0);
  const totalCurrentValue = holdings.reduce((sum, h) => sum + (h.current_value !== null ? Number(h.current_value) : 0), 0);

  let weightedSum = 0;
  let totalWeight = 0;
  for (const h of holdings) {
    if (h.annualized_return_pct === null || h.invested_value === null) continue;
    const weight = Number(h.invested_value);
    weightedSum += h.annualized_return_pct * weight;
    totalWeight += weight;
  }
  const proxyAnnualizedReturnPct = totalWeight > 0 ? Number((weightedSum / totalWeight).toFixed(2)) : null;

  return { totalInvestedValue, totalCurrentValue, proxyAnnualizedReturnPct };
}

function fmtNum(value: string | null, digits = 2): string {
  return value === null ? "—" : Number(value).toFixed(digits);
}

function fmtPct(value: number | null): string {
  return value === null ? "—" : `${value.toFixed(2)}%`;
}

function BenchmarkTable({
  title,
  totalCurrentValue,
  entries,
  tone,
}: {
  title: string;
  totalCurrentValue: number;
  entries: BenchmarkComparisonEntry[];
  tone: "positive" | "negative";
}) {
  return (
    <div>
      <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
        {title} -- ₹{totalCurrentValue.toFixed(2)}L
      </h4>
      {entries.length === 0 ? (
        <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">None.</p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="min-w-full divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
            <thead>
              <tr>
                <th className="px-2 py-1 text-left font-medium text-zinc-600 dark:text-zinc-400">Fund</th>
                <th className="px-2 py-1 text-left font-medium text-zinc-600 dark:text-zinc-400">Fund 3yr</th>
                <th className="px-2 py-1 text-left font-medium text-zinc-600 dark:text-zinc-400">Benchmark</th>
                <th className="px-2 py-1 text-left font-medium text-zinc-600 dark:text-zinc-400">Benchmark 3yr</th>
                <th className="px-2 py-1 text-left font-medium text-zinc-600 dark:text-zinc-400">Delta</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {entries.map((e, i) => (
                <tr key={i}>
                  <td className="px-2 py-1">{e.fund_name}</td>
                  <td className="px-2 py-1 text-zinc-500 dark:text-zinc-400">{e.fund_return_3y_pct.toFixed(2)}%</td>
                  <td className="px-2 py-1 text-zinc-500 dark:text-zinc-400">{e.benchmark_name}</td>
                  <td className="px-2 py-1 text-zinc-500 dark:text-zinc-400">
                    {e.benchmark_return_3y_pct.toFixed(2)}%
                  </td>
                  <td
                    className={`px-2 py-1 ${
                      tone === "positive"
                        ? "text-emerald-700 dark:text-emerald-400"
                        : "text-red-700 dark:text-red-400"
                    }`}
                  >
                    {e.delta_pct >= 0 ? "+" : ""}
                    {e.delta_pct.toFixed(2)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function emptyHoldingForm(defaultFundId: number | null): MfHoldingInput {
  return {
    mf_universe_id: defaultFundId ?? 0,
    is_direct: true,
    units: null,
    invested_value: null,
    xirr_pct: null,
    first_transaction_date: null,
    underperforming: false,
  };
}

// Columns a human curates by hand for the bulk CSV path -- scheme_name
// (not scheme_code: a real MFCentral/CAS export never has one, only a
// free-text fund name) must exactly match a fund already in the MF
// universe catalog, matched case-insensitively server-side. xirr_pct
// and current_value aren't here: xirr_pct because no source gives a real
// XIRR without a cashflow solver this app doesn't have yet (see F5.2
// decision, 2026-11-27) -- fill it in by hand afterward if you have it
// elsewhere; current_value because it's derived server-side from
// units * latest NAV, never trusted from an import (same decision).
const CSV_COLUMNS = [
  "scheme_name",
  "is_direct",
  "units",
  "invested_value",
  "first_transaction_date",
  "underperforming",
] as const;

const CSV_TEMPLATE = [
  CSV_COLUMNS.join(","),
  '"Example Large Cap Fund Direct Growth",Yes,1234.567,360000,2023-02-13,No',
  '"Example Short Duration Fund Regular Growth",No,500.123,240000,,No',
].join("\n");

function downloadCsvTemplate() {
  const blob = new Blob([CSV_TEMPLATE], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "mf_holdings_template.csv";
  a.click();
  URL.revokeObjectURL(url);
}

/** Minimal RFC4180-ish line splitter -- same approach as mf-universe's
 *  parser (MfUniverseSection.tsx): handles quoted fields and doubled ""
 *  as an escaped quote, since a fund name can contain a comma. */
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

type HoldingCsvRow = {
  scheme_name: string;
  is_direct: boolean;
  units: number;
  invested_value: number | null;
  first_transaction_date: string | null;
  underperforming: boolean;
};

function parseYesNo(raw: string, rowNum: number, column: string): boolean {
  const v = raw.trim().toLowerCase();
  if (v === "yes") return true;
  if (v === "no") return false;
  throw new Error(`Row ${rowNum}: ${column} must be "Yes" or "No", got "${raw}"`);
}

function csvRowsToHoldingInputs(rows: string[][]): HoldingCsvRow[] {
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
    const schemeName = get("scheme_name");
    const unitsRaw = get("units");
    if (!schemeName || !unitsRaw) {
      throw new Error(`Row ${rowNum}: scheme_name and units are required`);
    }
    const units = Number(unitsRaw);
    if (!Number.isFinite(units) || units <= 0) {
      throw new Error(`Row ${rowNum}: units must be a positive number, got "${unitsRaw}"`);
    }
    const investedRaw = get("invested_value");
    const underperformingRaw = get("underperforming");
    return {
      scheme_name: schemeName,
      is_direct: parseYesNo(get("is_direct"), rowNum, "is_direct"),
      units,
      invested_value: investedRaw ? Number(investedRaw) : null,
      first_transaction_date: get("first_transaction_date") || null,
      underperforming: underperformingRaw ? parseYesNo(underperformingRaw, rowNum, "underperforming") : false,
    };
  });
}

function HoldingRow({
  holding,
  funds,
  onSave,
  onRemove,
}: {
  holding: MfHolding;
  funds: MfUniverseFund[];
  onSave: (id: number, input: MfHoldingInput) => Promise<void>;
  onRemove: (id: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<MfHoldingInput>({
    mf_universe_id: holding.mf_universe_id,
    is_direct: holding.is_direct,
    units: holding.units !== null ? Number(holding.units) : null,
    invested_value: holding.invested_value !== null ? Number(holding.invested_value) : null,
    xirr_pct: holding.xirr_pct !== null ? Number(holding.xirr_pct) : null,
    first_transaction_date: holding.first_transaction_date,
    underperforming: holding.underperforming,
  });

  const resetForm = () =>
    setForm({
      mf_universe_id: holding.mf_universe_id,
      is_direct: holding.is_direct,
      units: holding.units !== null ? Number(holding.units) : null,
      invested_value: holding.invested_value !== null ? Number(holding.invested_value) : null,
      xirr_pct: holding.xirr_pct !== null ? Number(holding.xirr_pct) : null,
      first_transaction_date: holding.first_transaction_date,
      underperforming: holding.underperforming,
    });

  if (!editing) {
    return (
      <tr>
        <td className="px-3 py-2">
          {holding.fund_name}
          {holding.underperforming && (
            <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-800 dark:bg-red-950/50 dark:text-red-300">
              Underperforming
            </span>
          )}
        </td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">
          {holding.is_direct ? "Direct" : "Regular"}
        </td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">
          {MF_CATEGORY_LABELS[holding.category]}
        </td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">
          {holding.cap_size ? MF_CAP_SIZE_LABELS[holding.cap_size] : "—"}
        </td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">{fmtNum(holding.units, 3)}</td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">{fmtNum(holding.invested_value)}</td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">{fmtNum(holding.current_value)}</td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">
          {holding.xirr_pct === null ? "—" : `${Number(holding.xirr_pct).toFixed(2)}%`}
        </td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">{fmtPct(holding.annualized_return_pct)}</td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">
          {holding.first_transaction_date ?? "—"}
        </td>
        <td className="px-3 py-2 text-right">
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="px-2 py-1 text-xs font-medium text-zinc-600 hover:underline dark:text-zinc-400"
          >
            Edit
          </button>
          <button
            type="button"
            onClick={() => onRemove(holding.id)}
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
      <td className="px-3 py-2" colSpan={10}>
        <div className="grid gap-2 sm:grid-cols-4">
          <select
            value={form.mf_universe_id}
            onChange={(e) => setForm((f) => ({ ...f, mf_universe_id: Number(e.target.value) }))}
            className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          >
            {funds.map((fund) => (
              <option key={fund.id} value={fund.id}>
                {fund.name}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={form.is_direct}
              onChange={(e) => setForm((f) => ({ ...f, is_direct: e.target.checked }))}
            />
            Direct plan
          </label>
          <input
            type="number"
            step="0.001"
            value={form.units ?? ""}
            onChange={(e) => setForm((f) => ({ ...f, units: e.target.value ? Number(e.target.value) : null }))}
            placeholder="Units"
            className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
          <input
            type="number"
            step="0.01"
            value={form.invested_value ?? ""}
            onChange={(e) =>
              setForm((f) => ({ ...f, invested_value: e.target.value ? Number(e.target.value) : null }))
            }
            placeholder="Invested value (Rs Lakhs)"
            className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
          <input
            type="number"
            step="0.01"
            value={form.xirr_pct ?? ""}
            onChange={(e) => setForm((f) => ({ ...f, xirr_pct: e.target.value ? Number(e.target.value) : null }))}
            placeholder="XIRR % (optional)"
            className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
          <input
            type="date"
            value={form.first_transaction_date ?? ""}
            onChange={(e) => setForm((f) => ({ ...f, first_transaction_date: e.target.value || null }))}
            className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
          <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={form.underperforming}
              onChange={(e) => setForm((f) => ({ ...f, underperforming: e.target.checked }))}
            />
            Underperforming
          </label>
        </div>
        <div className="mt-2">
          <button
            type="button"
            onClick={async () => {
              await onSave(holding.id, form);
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

export function MfHoldingsSection() {
  const [profiles, setProfiles] = useState<InvestorProfile[]>([]);
  const [funds, setFunds] = useState<MfUniverseFund[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<number | "">("");
  const [holdings, setHoldings] = useState<MfHolding[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingHoldings, setLoadingHoldings] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploadResult, setUploadResult] = useState<string | null>(null);

  const [form, setForm] = useState<MfHoldingInput>(emptyHoldingForm(null));
  const [adding, setAdding] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [collapsedCategories, setCollapsedCategories] = useState<Set<MfCategory>>(new Set());
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [analysis, setAnalysis] = useState<{
    portfolioReturn: PortfolioReturnSummary;
    categoryBreakdown: CategoryBreakdown;
    directVsRegular: DirectVsRegularSummary;
    benchmarkComparison: BenchmarkComparisonResult;
  } | null>(null);
  const [analyzing, setAnalyzing] = useState(false);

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

  const load = useCallback(async () => {
    try {
      const [profileRows, fundRows] = await Promise.all([fetchInvestorProfiles(), fetchMfUniverse()]);
      // fetchMfUniverse comes back grouped by category (matching the MF
      // universe table's own curation-friendly order) -- alphabetical by
      // name is what's actually useful when picking a fund to add here.
      const sortedFunds = [...fundRows].sort((a, b) => a.name.localeCompare(b.name));
      setProfiles(profileRows);
      setFunds(sortedFunds);
      setForm((f) => ({ ...f, mf_universe_id: f.mf_universe_id || (sortedFunds[0]?.id ?? 0) }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const loadHoldings = useCallback(async (profileId: number) => {
    setLoadingHoldings(true);
    try {
      setHoldings(sortHoldingsForDisplay(await fetchMfHoldingsForProfile(profileId)));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load holdings");
    } finally {
      setLoadingHoldings(false);
    }
  }, []);

  useEffect(() => {
    if (selectedProfileId !== "") void loadHoldings(selectedProfileId);
    setAnalysis(null);
  }, [selectedProfileId, loadHoldings]);

  const handleAnalyze = async () => {
    if (selectedProfileId === "") return;
    setAnalyzing(true);
    setError(null);
    try {
      const [portfolioReturn, categoryBreakdown, directVsRegular, benchmarkComparison] = await Promise.all([
        fetchPortfolioReturn(selectedProfileId),
        fetchCategoryBreakdown(selectedProfileId),
        fetchDirectVsRegular(selectedProfileId),
        fetchBenchmarkComparison(selectedProfileId),
      ]);
      setAnalysis({ portfolioReturn, categoryBreakdown, directVsRegular, benchmarkComparison });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to analyze portfolio");
    } finally {
      setAnalyzing(false);
    }
  };

  const handleAddHolding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedProfileId === "") return;
    setAdding(true);
    setError(null);
    try {
      await addMfHolding(selectedProfileId, form);
      setForm(emptyHoldingForm(funds[0]?.id ?? null));
      await loadHoldings(selectedProfileId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Add holding failed");
    } finally {
      setAdding(false);
    }
  };

  const handleSaveHolding = async (id: number, input: MfHoldingInput) => {
    if (selectedProfileId === "") return;
    setError(null);
    try {
      await updateMfHolding(id, input);
      await loadHoldings(selectedProfileId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Update failed");
    }
  };

  const handleRemoveHolding = async (id: number) => {
    if (selectedProfileId === "") return;
    setError(null);
    try {
      await removeMfHolding(id);
      await loadHoldings(selectedProfileId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Remove failed");
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || selectedProfileId === "") return;
    // Replace-all is deliberate (see the CollapsibleSection description
    // above), but it's also an easy thing to forget and lose real data
    // to -- only prompt when there's actually something to lose.
    if (holdings.length > 0) {
      const profileName = profiles.find((p) => p.id === selectedProfileId)?.name ?? "this profile";
      const proceed = window.confirm(
        `This will replace ${profileName}'s ${holdings.length} existing holding${holdings.length === 1 ? "" : "s"} with whatever's in this file. Continue?`
      );
      if (!proceed) {
        if (fileInputRef.current) fileInputRef.current.value = "";
        return;
      }
    }
    setUploading(true);
    setError(null);
    setUploadResult(null);
    try {
      const text = await file.text();
      const rows = csvRowsToHoldingInputs(parseCsv(text));
      const count = await bulkUploadMfHoldings(selectedProfileId, rows);
      setUploadResult(`Uploaded ${count} holding${count === 1 ? "" : "s"}. This replaced the profile's previous holdings list.`);
      await loadHoldings(selectedProfileId);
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
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">MF holdings</h2>
        <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">Loading…</p>
      </section>
    );
  }

  return (
    <section>
      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
          {error}
        </p>
      )}

      <CollapsibleSection
        title="MF holdings"
        description="What an investor profile actually holds -- a point-in-time snapshot, replaced wholesale on each re-upload, not a transaction ledger."
      >
        <label className="block max-w-sm">
          <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Profile</span>
          <select
            value={selectedProfileId}
            onChange={(e) => setSelectedProfileId(e.target.value ? Number(e.target.value) : "")}
            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-zinc-900 shadow-sm dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
          >
            <option value="">Select a profile…</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>

        {selectedProfileId !== "" && funds.length === 0 && (
          <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">
            No funds in the MF universe catalog yet -- add some in the MF universe section above
            first.
          </p>
        )}

        {selectedProfileId !== "" && funds.length > 0 && (
          <div className="mt-4">
            <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
              <table className="min-w-full divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
                <thead className="bg-zinc-50 dark:bg-zinc-900/50">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">Fund</th>
                    <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">Plan</th>
                    <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">Category</th>
                    <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">Cap size</th>
                    <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">Units</th>
                    <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">Invested (L)</th>
                    <th
                      className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400"
                      title="Derived from units * latest NAV -- refreshed on save and on Backfill NAVs, never entered directly."
                    >
                      Current (L)
                    </th>
                    <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">XIRR</th>
                    <th
                      className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400"
                      title="Proxy only, not a real XIRR -- assumes the whole invested amount went in on the first transaction date."
                    >
                      Annualized
                    </th>
                    <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                      First txn
                    </th>
                    <th className="px-3 py-2 text-right font-medium text-zinc-600 dark:text-zinc-400" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 bg-white dark:divide-zinc-800 dark:bg-zinc-950">
                  {loadingHoldings ? (
                    <tr>
                      <td colSpan={11} className="px-3 py-4 text-center text-zinc-400 dark:text-zinc-500">
                        Loading…
                      </td>
                    </tr>
                  ) : holdings.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="px-3 py-4 text-center text-zinc-400 dark:text-zinc-500">
                        No holdings yet for this profile.
                      </td>
                    </tr>
                  ) : (
                    holdings.map((h, i) => {
                      const collapsed = collapsedCategories.has(h.category);
                      const isNewGroup = i === 0 || holdings[i - 1].category !== h.category;
                      const { totalInvestedValue, totalCurrentValue, proxyAnnualizedReturnPct } = isNewGroup
                        ? summarizeCategory(holdings.filter((x) => x.category === h.category))
                        : { totalInvestedValue: 0, totalCurrentValue: 0, proxyAnnualizedReturnPct: null };
                      return (
                        <Fragment key={h.id}>
                          {isNewGroup && (
                            <tr onClick={() => toggleCategory(h.category)} className="cursor-pointer select-none">
                              <td
                                colSpan={11}
                                className="bg-zinc-100 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800"
                              >
                                <div className="flex items-center justify-between">
                                  <span>
                                    {collapsed ? "▶" : "▼"} {MF_CATEGORY_LABELS[h.category]}
                                  </span>
                                  <span
                                    title="Proxy annualized return: invested-value-weighted average of each holding's own annualized return, not a real portfolio XIRR."
                                  >
                                    Invested: {totalInvestedValue.toFixed(2)}L · Current: {totalCurrentValue.toFixed(2)}L ·{" "}
                                    Annualized (proxy): {fmtPct(proxyAnnualizedReturnPct)}
                                  </span>
                                </div>
                              </td>
                            </tr>
                          )}
                          {!collapsed && (
                            <HoldingRow
                              holding={h}
                              funds={funds}
                              onSave={handleSaveHolding}
                              onRemove={handleRemoveHolding}
                            />
                          )}
                        </Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <div className="mt-4">
              <button
                type="button"
                disabled={analyzing}
                onClick={handleAnalyze}
                className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white"
              >
                {analyzing ? "Analyzing…" : "Analyze my Portfolio"}
              </button>
            </div>

            {analysis && (
              <div className="mt-4 space-y-6 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Results</h3>

                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                    Portfolio return
                  </h4>
                  <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div>
                      <div className="text-xs text-zinc-500 dark:text-zinc-400">Invested</div>
                      <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {analysis.portfolioReturn.total_invested_value.toFixed(2)}L
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-zinc-500 dark:text-zinc-400">Current</div>
                      <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {analysis.portfolioReturn.total_current_value.toFixed(2)}L
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-zinc-500 dark:text-zinc-400">Absolute return</div>
                      <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {analysis.portfolioReturn.absolute_return_pct !== null
                          ? `${analysis.portfolioReturn.absolute_return_pct.toFixed(2)}%`
                          : "—"}{" "}
                        ({analysis.portfolioReturn.absolute_return_amt >= 0 ? "+" : ""}
                        {analysis.portfolioReturn.absolute_return_amt.toFixed(2)}L)
                      </div>
                    </div>
                    <div title="Proxy only, not a real portfolio XIRR -- see F5.2 design notes">
                      <div className="text-xs text-zinc-500 dark:text-zinc-400">Annualized (proxy)</div>
                      <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {analysis.portfolioReturn.proxy_annualized_return_pct !== null
                          ? `${analysis.portfolioReturn.proxy_annualized_return_pct.toFixed(2)}%`
                          : "—"}
                      </div>
                    </div>
                  </div>
                </div>

                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                    Category breakdown (current value)
                  </h4>
                  <div className="mt-2 grid grid-cols-3 gap-3">
                    <div>
                      <div className="text-xs text-zinc-500 dark:text-zinc-400">Equity</div>
                      <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {analysis.categoryBreakdown.equity_current_value.toFixed(2)}L (
                        {analysis.categoryBreakdown.equity_pct ?? "—"}%)
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-zinc-500 dark:text-zinc-400">Hybrid</div>
                      <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {analysis.categoryBreakdown.hybrid_current_value.toFixed(2)}L (
                        {analysis.categoryBreakdown.hybrid_pct ?? "—"}%)
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-zinc-500 dark:text-zinc-400">Fixed Income</div>
                      <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {analysis.categoryBreakdown.fixed_income_current_value.toFixed(2)}L (
                        {analysis.categoryBreakdown.fixed_income_pct ?? "—"}%)
                      </div>
                    </div>
                  </div>
                </div>

                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                    Direct vs. Regular
                  </h4>
                  <p className="mt-2 text-sm text-zinc-700 dark:text-zinc-300">
                    {analysis.directVsRegular.direct_count} of {analysis.directVsRegular.total_count} funds (₹
                    {analysis.directVsRegular.direct_current_value.toFixed(2)}L) are in Direct plans (
                    {analysis.directVsRegular.regular_count} funds, ₹
                    {analysis.directVsRegular.regular_current_value.toFixed(2)}L, in Regular).
                  </p>
                </div>

                <BenchmarkTable
                  title="Beating benchmark"
                  totalCurrentValue={analysis.benchmarkComparison.beating_total_current_value}
                  entries={analysis.benchmarkComparison.beating}
                  tone="positive"
                />
                <BenchmarkTable
                  title="Lagging benchmark"
                  totalCurrentValue={analysis.benchmarkComparison.lagging_total_current_value}
                  entries={analysis.benchmarkComparison.lagging}
                  tone="negative"
                />
                {analysis.benchmarkComparison.excluded_count > 0 && (
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {analysis.benchmarkComparison.excluded_count} fund(s) excluded from the benchmark comparison --
                    missing a 3yr return or no benchmark derivable yet.
                  </p>
                )}
              </div>
            )}

            <h3 className="mt-6 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Add a holding
            </h3>
            <form onSubmit={handleAddHolding} className="mt-2 grid gap-3 sm:grid-cols-4 sm:items-end">
              <label className="block">
                <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Fund</span>
                <select
                  value={form.mf_universe_id}
                  onChange={(e) => setForm((f) => ({ ...f, mf_universe_id: Number(e.target.value) }))}
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                >
                  {funds.map((fund) => (
                    <option key={fund.id} value={fund.id}>
                      {fund.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2 pb-2 text-sm text-zinc-700 dark:text-zinc-300">
                <input
                  type="checkbox"
                  checked={form.is_direct}
                  onChange={(e) => setForm((f) => ({ ...f, is_direct: e.target.checked }))}
                />
                Direct plan
              </label>
              <label className="block">
                <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Units</span>
                <input
                  type="number"
                  step="0.001"
                  required
                  value={form.units ?? ""}
                  onChange={(e) => setForm((f) => ({ ...f, units: e.target.value ? Number(e.target.value) : null }))}
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                  Invested value (Rs Lakhs)
                </span>
                <input
                  type="number"
                  step="0.01"
                  value={form.invested_value ?? ""}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, invested_value: e.target.value ? Number(e.target.value) : null }))
                  }
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                  XIRR % (optional)
                </span>
                <input
                  type="number"
                  step="0.01"
                  value={form.xirr_pct ?? ""}
                  onChange={(e) => setForm((f) => ({ ...f, xirr_pct: e.target.value ? Number(e.target.value) : null }))}
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                  First transaction date
                </span>
                <input
                  type="date"
                  value={form.first_transaction_date ?? ""}
                  onChange={(e) => setForm((f) => ({ ...f, first_transaction_date: e.target.value || null }))}
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </label>
              <label className="flex items-center gap-2 pb-2 text-sm text-zinc-700 dark:text-zinc-300">
                <input
                  type="checkbox"
                  checked={form.underperforming}
                  onChange={(e) => setForm((f) => ({ ...f, underperforming: e.target.checked }))}
                />
                Underperforming
              </label>
              <button
                type="submit"
                disabled={adding}
                className="rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900 sm:col-span-4"
              >
                {adding ? "Adding…" : "+ Add holding"}
              </button>
            </form>

            <h3 className="mt-6 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Bulk upload via CSV
            </h3>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Required columns: scheme_name (must exactly match a fund name already in the MF
              universe catalog above), is_direct (Yes/No), units. Optional: invested_value (raw
              Rupees, as shown in a MFCentral/CAS export -- converted to Rs Lakhs automatically),
              first_transaction_date (YYYY-MM-DD), underperforming (Yes/No). No current_value
              column -- it&apos;s derived from units * latest NAV, same as the manual form.
              Replaces this profile&apos;s entire holdings list -- it isn&apos;t an incremental
              add.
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
                className="text-sm text-zinc-600 dark:text-zinc-400"
              />
            </div>
            {uploadResult && (
              <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-400">{uploadResult}</p>
            )}
          </div>
        )}
      </CollapsibleSection>
    </section>
  );
}
