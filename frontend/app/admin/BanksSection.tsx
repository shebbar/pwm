"use client";

import { useCallback, useEffect, useState } from "react";
import {
  addBanks,
  addFdDataSource,
  addFdUniverseRate,
  approveAction,
  BANK_TYPE_LABELS,
  fetchBanks,
  fetchFdDataSources,
  fetchFdUniverse,
  fetchPendingActions,
  isInsured,
  refreshFdDataSource,
  rejectAction,
  removeBank,
  removeFdDataSource,
  removeFdUniverseRate,
  updateBank,
  updateFdDataSource,
  type Bank,
  type BankType,
  type FdDataSource,
  type FdRateScrapeAfterSummary,
  type FdRateScrapeBeforeSummary,
  type FdUniverseRate,
  type PendingAction,
} from "@/lib/api";

const FD_SCRAPE_TOOL_NAME = "propose_fd_rate_scrape";

const BANK_TYPE_OPTIONS: BankType[] = ["large_bank", "small_bank", "nbfc"];
const STALE_AFTER_DAYS = 60;

function daysSince(dateStr: string | null): number | null {
  if (!dateStr) return null;
  const diffMs = Date.now() - new Date(dateStr).getTime();
  return Math.floor(diffMs / (1000 * 60 * 60 * 24));
}

function BankRow({
  bank,
  onSave,
  onRemove,
}: {
  bank: Bank;
  onSave: (id: number, name: string, type: BankType, flexibleFdAvailable: boolean) => Promise<void>;
  onRemove: (id: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(bank.name);
  const [type, setType] = useState<BankType>(bank.type);
  const [flexibleFdAvailable, setFlexibleFdAvailable] = useState(bank.flexible_fd_available);

  if (!editing) {
    return (
      <tr>
        <td className="px-3 py-2">{bank.name}</td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">
          {BANK_TYPE_LABELS[bank.type]}
        </td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">
          {bank.flexible_fd_available ? "Yes" : "No"}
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
            onClick={() => onRemove(bank.id)}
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
      <td className="px-3 py-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
        />
      </td>
      <td className="px-3 py-2">
        <select
          value={type}
          onChange={(e) => setType(e.target.value as BankType)}
          className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
        >
          {BANK_TYPE_OPTIONS.map((t) => (
            <option key={t} value={t}>
              {BANK_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
      </td>
      <td className="px-3 py-2">
        <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
          <input
            type="checkbox"
            checked={flexibleFdAvailable}
            onChange={(e) => setFlexibleFdAvailable(e.target.checked)}
          />
          Flexible payout
        </label>
      </td>
      <td className="px-3 py-2 text-right">
        <button
          type="button"
          onClick={async () => {
            await onSave(bank.id, name, type, flexibleFdAvailable);
            setEditing(false);
          }}
          className="px-2 py-1 text-xs font-medium text-zinc-900 hover:underline dark:text-zinc-100"
        >
          Save
        </button>
        <button
          type="button"
          onClick={() => {
            setName(bank.name);
            setType(bank.type);
            setFlexibleFdAvailable(bank.flexible_fd_available);
            setEditing(false);
          }}
          className="ml-2 px-2 py-1 text-xs font-medium text-zinc-500 hover:underline dark:text-zinc-400"
        >
          Cancel
        </button>
      </td>
    </tr>
  );
}

function FdDataSourceRow({
  source,
  onSave,
  onRemove,
  onRefresh,
  refreshing,
}: {
  source: FdDataSource;
  onSave: (
    id: number,
    name: string | null,
    sourceUri: string,
    altUri: string | null,
    refreshCadenceDays: number,
    maturityTabLabel: string | null
  ) => Promise<void>;
  onRemove: (id: number) => void;
  onRefresh: (id: number) => void;
  refreshing: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(source.name ?? "");
  const [sourceUri, setSourceUri] = useState(source.source_uri);
  const [altUri, setAltUri] = useState(source.alt_uri ?? "");
  const [cadence, setCadence] = useState(String(source.refresh_cadence_days));
  const [tabLabel, setTabLabel] = useState(source.maturity_tab_label ?? "");

  const days = daysSince(source.last_refreshed_date);
  const stale = days === null || days >= source.refresh_cadence_days;

  if (!editing) {
    return (
      <tr>
        <td className="px-3 py-2">{source.bank_name}</td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">{source.name ?? "—"}</td>
        <td className="max-w-xs truncate px-3 py-2 text-zinc-500 dark:text-zinc-400">
          {source.source_uri}
        </td>
        <td className={`px-3 py-2 text-xs ${stale ? "text-amber-700 dark:text-amber-400" : "text-zinc-500 dark:text-zinc-400"}`}>
          {source.last_refreshed_date
            ? `${source.last_refreshed_date} (${days}d ago)`
            : "Never"}
        </td>
        <td className="px-3 py-2">{source.refresh_cadence_days}</td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">
          {source.maturity_tab_label ?? "—"}
        </td>
        <td className="px-3 py-2 text-right">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => onRefresh(source.id)}
            className={`px-2 py-1 text-xs font-medium hover:underline disabled:opacity-60 ${
              stale ? "text-amber-700 dark:text-amber-400" : "text-zinc-600 dark:text-zinc-400"
            }`}
          >
            {refreshing ? "Scraping…" : "Refresh"}
          </button>
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="ml-2 px-2 py-1 text-xs font-medium text-zinc-600 hover:underline dark:text-zinc-400"
          >
            Edit
          </button>
          <button
            type="button"
            onClick={() => onRemove(source.id)}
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
      <td className="px-3 py-2">{source.bank_name}</td>
      <td className="px-3 py-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
        />
      </td>
      <td className="px-3 py-2">
        <input
          value={sourceUri}
          onChange={(e) => setSourceUri(e.target.value)}
          className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
        />
      </td>
      <td className="px-3 py-2">
        <input
          value={altUri}
          onChange={(e) => setAltUri(e.target.value)}
          className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
        />
      </td>
      <td className="px-3 py-2">
        <input
          type="number"
          min={1}
          value={cadence}
          onChange={(e) => setCadence(e.target.value)}
          className="w-20 rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
        />
      </td>
      <td className="px-3 py-2">
        <input
          value={tabLabel}
          onChange={(e) => setTabLabel(e.target.value)}
          placeholder="e.g. Maturity"
          className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
        />
      </td>
      <td className="px-3 py-2 text-right">
        <button
          type="button"
          onClick={async () => {
            await onSave(source.id, name || null, sourceUri, altUri || null, Number(cadence), tabLabel || null);
            setEditing(false);
          }}
          className="px-2 py-1 text-xs font-medium text-zinc-900 hover:underline dark:text-zinc-100"
        >
          Save
        </button>
        <button
          type="button"
          onClick={() => {
            setName(source.name ?? "");
            setSourceUri(source.source_uri);
            setAltUri(source.alt_uri ?? "");
            setCadence(String(source.refresh_cadence_days));
            setTabLabel(source.maturity_tab_label ?? "");
            setEditing(false);
          }}
          className="ml-2 px-2 py-1 text-xs font-medium text-zinc-500 hover:underline dark:text-zinc-400"
        >
          Cancel
        </button>
      </td>
    </tr>
  );
}

/** Collapsed by default -- these lists (banks, sources, rates) grow large
 *  and most visits only need one of them open at a time, not all three
 *  dumped on screen. Native <details> rather than a useState toggle: no
 *  extra state to wire per section, and matches the pattern the pending-
 *  scrape screenshot block already uses elsewhere in this file. */
function CollapsibleSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <details className="group mt-6 [&:not(:first-of-type)]:border-t [&:not(:first-of-type)]:border-zinc-200 [&:not(:first-of-type)]:pt-6 dark:[&:not(:first-of-type)]:border-zinc-800">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
        <span className="inline-block text-zinc-400 transition-transform group-open:rotate-90 dark:text-zinc-500">
          ▶
        </span>
        {title}
      </summary>
      {description && (
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{description}</p>
      )}
      <div className="mt-3">{children}</div>
    </details>
  );
}

export function BanksSection() {
  const [banks, setBanks] = useState<Bank[]>([]);
  const [sources, setSources] = useState<FdDataSource[]>([]);
  const [rates, setRates] = useState<FdUniverseRate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [newNames, setNewNames] = useState("");
  const [newType, setNewType] = useState<BankType>("large_bank");
  const [addingBank, setAddingBank] = useState(false);

  const [sourceBankId, setSourceBankId] = useState<number | "">("");
  const [sourceName, setSourceName] = useState("");
  const [sourceUri, setSourceUri] = useState("");
  const [sourceAltUri, setSourceAltUri] = useState("");
  const [sourceCadence, setSourceCadence] = useState("60");
  const [sourceTabLabel, setSourceTabLabel] = useState("");
  const [addingSource, setAddingSource] = useState(false);

  const [rateBankId, setRateBankId] = useState<number | "">("");
  const [rateStart, setRateStart] = useState("");
  const [rateEnd, setRateEnd] = useState("");
  const [rateValue, setRateValue] = useState("");
  const [addingRate, setAddingRate] = useState(false);

  const [pendingScrapes, setPendingScrapes] = useState<PendingAction[]>([]);
  const [refreshingSourceId, setRefreshingSourceId] = useState<number | null>(null);
  const [decidingScrapeId, setDecidingScrapeId] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const [bankRows, sourceRows, rateRows, actionRows] = await Promise.all([
        fetchBanks(),
        fetchFdDataSources(),
        fetchFdUniverse(),
        fetchPendingActions("pending"),
      ]);
      setBanks(bankRows);
      setSources(sourceRows);
      setRates(rateRows);
      setPendingScrapes(actionRows.filter((a) => a.tool_name === FD_SCRAPE_TOOL_NAME));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load banks");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAddBanks = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddingBank(true);
    setError(null);
    try {
      await addBanks(newNames, newType);
      setNewNames("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Add bank failed");
    } finally {
      setAddingBank(false);
    }
  };

  const handleSaveBank = async (id: number, name: string, type: BankType, flexibleFdAvailable: boolean) => {
    setError(null);
    try {
      await updateBank(id, name, type, flexibleFdAvailable);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Update failed");
    }
  };

  const handleRemoveBank = async (id: number) => {
    setError(null);
    try {
      await removeBank(id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Remove failed");
    }
  };

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sourceBankId === "") return;
    setAddingSource(true);
    setError(null);
    try {
      await addFdDataSource(
        sourceBankId,
        sourceName || null,
        sourceUri,
        sourceAltUri || null,
        Number(sourceCadence),
        sourceTabLabel || null
      );
      setSourceName("");
      setSourceUri("");
      setSourceAltUri("");
      setSourceCadence("60");
      setSourceTabLabel("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Add FD data source failed");
    } finally {
      setAddingSource(false);
    }
  };

  const handleSaveSource = async (
    id: number,
    name: string | null,
    uri: string,
    altUri: string | null,
    cadence: number,
    maturityTabLabel: string | null
  ) => {
    setError(null);
    try {
      await updateFdDataSource(id, name, uri, altUri, cadence, maturityTabLabel);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Update failed");
    }
  };

  const handleRemoveSource = async (id: number) => {
    setError(null);
    try {
      await removeFdDataSource(id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Remove failed");
    }
  };

  const handleRefreshSource = async (id: number) => {
    setError(null);
    setRefreshingSourceId(id);
    try {
      await refreshFdDataSource(id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refresh failed");
    } finally {
      setRefreshingSourceId(null);
    }
  };

  const handleApproveScrape = async (id: number) => {
    setError(null);
    setDecidingScrapeId(id);
    try {
      await approveAction(id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Approve failed");
    } finally {
      setDecidingScrapeId(null);
    }
  };

  const handleRejectScrape = async (id: number) => {
    setError(null);
    setDecidingScrapeId(id);
    try {
      await rejectAction(id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Reject failed");
    } finally {
      setDecidingScrapeId(null);
    }
  };

  const handleAddRate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (rateBankId === "") return;
    setAddingRate(true);
    setError(null);
    try {
      await addFdUniverseRate(rateBankId, Number(rateStart), Number(rateEnd), Number(rateValue));
      setRateStart("");
      setRateEnd("");
      setRateValue("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Add FD rate failed");
    } finally {
      setAddingRate(false);
    }
  };

  const handleRemoveRate = async (id: number) => {
    setError(null);
    try {
      await removeFdUniverseRate(id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Remove failed");
    }
  };

  if (loading) {
    return (
      <section>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Banks</h2>
        <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">Loading…</p>
      </section>
    );
  }

  const banksWithoutSource = banks.filter((b) => !sources.some((s) => s.bank_id === b.id));
  const banksWithSource = banks.filter((b) => sources.some((s) => s.bank_id === b.id));

  return (
    <section>
      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
          {error}
        </p>
      )}

      <CollapsibleSection
        title="Banks"
        description="The shared catalog of banks/NBFCs -- both her own and comparison-only entities."
      >
      <div className="mt-4 overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
        <table className="min-w-full divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
          <thead className="bg-zinc-50 dark:bg-zinc-900/50">
            <tr>
              <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                Name
              </th>
              <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                Type
              </th>
              <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                Flexible payout
              </th>
              <th className="px-3 py-2 text-right font-medium text-zinc-600 dark:text-zinc-400" />
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100 bg-white dark:divide-zinc-800 dark:bg-zinc-950">
            {banks.length === 0 && (
              <tr>
                <td colSpan={4} className="px-3 py-4 text-center text-zinc-400 dark:text-zinc-500">
                  No banks yet.
                </td>
              </tr>
            )}
            {banks.map((b) => (
              <BankRow key={b.id} bank={b} onSave={handleSaveBank} onRemove={handleRemoveBank} />
            ))}
          </tbody>
        </table>
      </div>

      <form onSubmit={handleAddBanks} className="mt-3 grid gap-3 sm:grid-cols-3 sm:items-end">
        <label className="block sm:col-span-2">
          <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Name(s), comma separated
          </span>
          <input
            type="text"
            required
            placeholder="HDFC Bank, ICICI Bank"
            value={newNames}
            onChange={(e) => setNewNames(e.target.value)}
            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
          />
        </label>
        <label className="block">
          <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Type</span>
          <select
            value={newType}
            onChange={(e) => setNewType(e.target.value as BankType)}
            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
          >
            {BANK_TYPE_OPTIONS.map((t) => (
              <option key={t} value={t}>
                {BANK_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          disabled={addingBank}
          className="rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900 sm:col-span-3"
        >
          {addingBank ? "Adding…" : "+ Add bank(s)"}
        </button>
      </form>
      </CollapsibleSection>

      <CollapsibleSection
        title="FD data sources"
        description="One source per bank -- where its FD rates get scraped from. Refresh fetches the page, extracts rates via the LLM, and stages them for review below -- nothing is written until approved. A bank needs a source here before it can have rates below."
      >
      <div className="mt-2 overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
        <table className="min-w-full divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
          <thead className="bg-zinc-50 dark:bg-zinc-900/50">
            <tr>
              <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">Bank</th>
              <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">Name</th>
              <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                Source URI
              </th>
              <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                Last refreshed
              </th>
              <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                Cadence (days)
              </th>
              <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                Maturity tab
              </th>
              <th className="px-3 py-2 text-right font-medium text-zinc-600 dark:text-zinc-400" />
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100 bg-white dark:divide-zinc-800 dark:bg-zinc-950">
            {sources.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-4 text-center text-zinc-400 dark:text-zinc-500">
                  No data sources yet.
                </td>
              </tr>
            )}
            {sources.map((s) => (
              <FdDataSourceRow
                key={s.id}
                source={s}
                onSave={handleSaveSource}
                onRemove={handleRemoveSource}
                onRefresh={handleRefreshSource}
                refreshing={refreshingSourceId === s.id}
              />
            ))}
          </tbody>
        </table>
      </div>

      <form onSubmit={handleAddSource} className="mt-3 grid gap-3 sm:grid-cols-6 sm:items-end">
        <label className="block">
          <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Bank</span>
          <select
            required
            value={sourceBankId}
            onChange={(e) => setSourceBankId(e.target.value ? Number(e.target.value) : "")}
            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
          >
            <option value="">Select…</option>
            {banksWithoutSource.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Name (optional)
          </span>
          <input
            type="text"
            value={sourceName}
            onChange={(e) => setSourceName(e.target.value)}
            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
          />
        </label>
        <label className="block">
          <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Source URI</span>
          <input
            type="text"
            required
            value={sourceUri}
            onChange={(e) => setSourceUri(e.target.value)}
            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
          />
        </label>
        <label className="block">
          <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Alt URI (optional)
          </span>
          <input
            type="text"
            value={sourceAltUri}
            onChange={(e) => setSourceAltUri(e.target.value)}
            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
          />
        </label>
        <label className="block">
          <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Cadence (days)
          </span>
          <input
            type="number"
            min={1}
            value={sourceCadence}
            onChange={(e) => setSourceCadence(e.target.value)}
            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
          />
        </label>
        <label className="block">
          <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Maturity tab (optional)
          </span>
          <input
            type="text"
            value={sourceTabLabel}
            onChange={(e) => setSourceTabLabel(e.target.value)}
            placeholder="e.g. Maturity"
            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
          />
        </label>
        <button
          type="submit"
          disabled={addingSource}
          className="rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900 sm:col-span-6"
        >
          {addingSource ? "Adding…" : "+ Add data source"}
        </button>
      </form>
      </CollapsibleSection>

      {pendingScrapes.length > 0 && (
        <div className="mt-6">
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Pending scrape proposals
          </h3>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            A scrape found these rates but hasn't written anything yet -- compare against the
            screenshot (exactly what was read) before approving.
          </p>
          <div className="mt-3 space-y-4">
            {pendingScrapes.map((action) => {
              const before = action.before_summary as FdRateScrapeBeforeSummary;
              const after = action.after_summary as FdRateScrapeAfterSummary;
              const dataSourceId = (action.proposed_input as { data_source_id: number }).data_source_id;
              const bankName =
                sources.find((s) => s.id === dataSourceId)?.bank_name ?? `data source ${dataSourceId}`;
              const deciding = decidingScrapeId === action.id;
              return (
                <div
                  key={action.id}
                  className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/40"
                >
                  <p className="font-medium text-amber-900 dark:text-amber-100">
                    {bankName} -- {after.rates.length} rate band{after.rates.length === 1 ? "" : "s"} found
                  </p>
                  <div className="mt-2 grid gap-3 sm:grid-cols-2">
                    <div>
                      <p className="text-xs font-semibold text-amber-800 dark:text-amber-200">
                        Current ({before.rates.length})
                      </p>
                      <ul className="mt-1 text-xs text-amber-800 dark:text-amber-200">
                        {before.rates.length === 0 && <li>None on file</li>}
                        {before.rates.map((r, i) => (
                          <li key={i}>
                            {r.tenure_start_days}–{r.tenure_end_days}d: {r.rate_pct}%
                            {r.women_specific_rate_pct !== null && ` (women: ${r.women_specific_rate_pct}%)`}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-amber-800 dark:text-amber-200">
                        Proposed ({after.rates.length})
                      </p>
                      <ul className="mt-1 text-xs text-amber-800 dark:text-amber-200">
                        {after.rates.map((r, i) => (
                          <li key={i}>
                            {r.tenure_label ? `${r.tenure_label} (${r.tenure_start_days}–${r.tenure_end_days}d)` : `${r.tenure_start_days}–${r.tenure_end_days}d`}
                            : {r.rate_pct}%
                            {r.women_specific_rate_pct !== null && ` (women: ${r.women_specific_rate_pct}%)`}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                  <details className="mt-3">
                    <summary className="cursor-pointer text-xs font-medium text-amber-800 dark:text-amber-200">
                      {after.screenshot_data_uri.startsWith("data:application/pdf")
                        ? "Show source PDF (exactly what the scraper read)"
                        : "Show screenshot (exactly what the scraper read)"}
                    </summary>
                    {after.screenshot_data_uri.startsWith("data:application/pdf") ? (
                      <embed
                        src={after.screenshot_data_uri}
                        type="application/pdf"
                        className="mt-2 h-[600px] w-full rounded border border-amber-200 dark:border-amber-900"
                      />
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element -- a base64 data URI, not an optimizable remote image
                      <img
                        src={after.screenshot_data_uri}
                        alt={`${bankName} FD rates page screenshot`}
                        className="mt-2 max-h-[600px] w-full rounded border border-amber-200 object-contain dark:border-amber-900"
                      />
                    )}
                  </details>
                  <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
                    Expires {new Date(action.expires_at).toLocaleString()}
                  </p>
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      disabled={deciding}
                      onClick={() => handleApproveScrape(action.id)}
                      className="rounded-md bg-amber-900 px-3 py-1 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-50 dark:bg-amber-100 dark:text-amber-900"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={deciding}
                      onClick={() => handleRejectScrape(action.id)}
                      className="rounded-md border border-amber-300 px-3 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-700 dark:text-amber-100 dark:hover:bg-amber-900/40"
                    >
                      Reject
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <CollapsibleSection
        title="FD rates"
        description={'Tenure is a range (e.g. "46-60 days"), not a single value -- matches how banks actually publish FD rate cards. Ranges can\'t overlap for the same bank.'}
      >
      <div className="mt-2 overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
        <table className="min-w-full divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
          <thead className="bg-zinc-50 dark:bg-zinc-900/50">
            <tr>
              <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                Bank
              </th>
              <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                Tenure (days)
              </th>
              <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                Rate (%)
              </th>
              <th className="px-3 py-2 text-right font-medium text-zinc-600 dark:text-zinc-400" />
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100 bg-white dark:divide-zinc-800 dark:bg-zinc-950">
            {rates.length === 0 && (
              <tr>
                <td colSpan={4} className="px-3 py-4 text-center text-zinc-400 dark:text-zinc-500">
                  No FD rates yet.
                </td>
              </tr>
            )}
            {rates.map((r) => (
              <tr key={r.id}>
                <td className="px-3 py-2">
                  {r.bank_name}{" "}
                  <span className="text-xs text-zinc-400 dark:text-zinc-500">
                    ({BANK_TYPE_LABELS[r.bank_type]})
                  </span>{" "}
                  <span
                    title={isInsured(r.bank_type) ? "DICGC-insured up to Rs 5L" : "Not DICGC-insured"}
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      isInsured(r.bank_type)
                        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                        : "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                    }`}
                  >
                    {isInsured(r.bank_type) ? "Insured ≤ ₹5L" : "Not insured"}
                  </span>{" "}
                  {r.flexible_fd_available && (
                    <span
                      title="Also offers monthly/quarterly payout schemes, at a lower rate than maturity payout"
                      className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-medium text-sky-800 dark:bg-sky-950/50 dark:text-sky-300"
                    >
                      Flexible payout
                    </span>
                  )}
                </td>
                <td className="px-3 py-2">
                  {r.tenure_start_days}–{r.tenure_end_days}
                </td>
                <td className="px-3 py-2">{r.rate_pct}</td>
                <td className="px-3 py-2 text-right">
                  <button
                    type="button"
                    onClick={() => handleRemoveRate(r.id)}
                    className="px-2 py-1 text-xs font-medium text-red-700 hover:underline dark:text-red-400"
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {banksWithSource.length === 0 ? (
        <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
          No banks have a data source configured yet -- add one above first.
        </p>
      ) : (
        <form onSubmit={handleAddRate} className="mt-3 grid gap-3 sm:grid-cols-4 sm:items-end">
          <label className="block">
            <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Bank</span>
            <select
              required
              value={rateBankId}
              onChange={(e) => setRateBankId(e.target.value ? Number(e.target.value) : "")}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            >
              <option value="">Select…</option>
              {banksWithSource.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
              Tenure start (days)
            </span>
            <input
              type="number"
              required
              min={1}
              value={rateStart}
              onChange={(e) => setRateStart(e.target.value)}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
              Tenure end (days)
            </span>
            <input
              type="number"
              required
              min={1}
              value={rateEnd}
              onChange={(e) => setRateEnd(e.target.value)}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Rate (%)</span>
            <input
              type="number"
              required
              step="0.01"
              value={rateValue}
              onChange={(e) => setRateValue(e.target.value)}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
          </label>
          <button
            type="submit"
            disabled={addingRate}
            className="rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900 sm:col-span-4"
          >
            {addingRate ? "Adding…" : "+ Add rate"}
          </button>
        </form>
      )}
      </CollapsibleSection>
    </section>
  );
}
