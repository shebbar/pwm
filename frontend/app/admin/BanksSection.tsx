"use client";

import { useCallback, useEffect, useState } from "react";
import {
  addBanks,
  addFdDataSource,
  addFdUniverseRate,
  BANK_TYPE_LABELS,
  fetchBanks,
  fetchFdDataSources,
  fetchFdUniverse,
  isInsured,
  refreshFdDataSource,
  removeBank,
  removeFdDataSource,
  removeFdUniverseRate,
  updateBank,
  updateFdDataSource,
  type Bank,
  type BankType,
  type FdDataSource,
  type FdUniverseRate,
} from "@/lib/api";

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
  onSave: (id: number, name: string, type: BankType) => Promise<void>;
  onRemove: (id: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(bank.name);
  const [type, setType] = useState<BankType>(bank.type);

  if (!editing) {
    return (
      <tr>
        <td className="px-3 py-2">{bank.name}</td>
        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">
          {BANK_TYPE_LABELS[bank.type]}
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
      <td className="px-3 py-2 text-right">
        <button
          type="button"
          onClick={async () => {
            await onSave(bank.id, name, type);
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
}: {
  source: FdDataSource;
  onSave: (
    id: number,
    name: string | null,
    sourceUri: string,
    altUri: string | null,
    refreshCadenceDays: number
  ) => Promise<void>;
  onRemove: (id: number) => void;
  onRefresh: (id: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(source.name ?? "");
  const [sourceUri, setSourceUri] = useState(source.source_uri);
  const [altUri, setAltUri] = useState(source.alt_uri ?? "");
  const [cadence, setCadence] = useState(String(source.refresh_cadence_days));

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
        <td className="px-3 py-2 text-right">
          <button
            type="button"
            onClick={() => onRefresh(source.id)}
            className={`px-2 py-1 text-xs font-medium hover:underline ${
              stale ? "text-amber-700 dark:text-amber-400" : "text-zinc-600 dark:text-zinc-400"
            }`}
          >
            Refresh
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
      <td className="px-3 py-2 text-right">
        <button
          type="button"
          onClick={async () => {
            await onSave(source.id, name || null, sourceUri, altUri || null, Number(cadence));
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
  const [addingSource, setAddingSource] = useState(false);

  const [rateBankId, setRateBankId] = useState<number | "">("");
  const [rateStart, setRateStart] = useState("");
  const [rateEnd, setRateEnd] = useState("");
  const [rateValue, setRateValue] = useState("");
  const [addingRate, setAddingRate] = useState(false);

  const load = useCallback(async () => {
    try {
      const [bankRows, sourceRows, rateRows] = await Promise.all([
        fetchBanks(),
        fetchFdDataSources(),
        fetchFdUniverse(),
      ]);
      setBanks(bankRows);
      setSources(sourceRows);
      setRates(rateRows);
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

  const handleSaveBank = async (id: number, name: string, type: BankType) => {
    setError(null);
    try {
      await updateBank(id, name, type);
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
        Number(sourceCadence)
      );
      setSourceName("");
      setSourceUri("");
      setSourceAltUri("");
      setSourceCadence("60");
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
    cadence: number
  ) => {
    setError(null);
    try {
      await updateFdDataSource(id, name, uri, altUri, cadence);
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
    try {
      await refreshFdDataSource(id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refresh failed");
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
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Banks</h2>
      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
        The shared catalog of banks/NBFCs -- both her own and comparison-only entities.
      </p>

      {error && (
        <p className="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
          {error}
        </p>
      )}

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
              <th className="px-3 py-2 text-right font-medium text-zinc-600 dark:text-zinc-400" />
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100 bg-white dark:divide-zinc-800 dark:bg-zinc-950">
            {banks.length === 0 && (
              <tr>
                <td colSpan={3} className="px-3 py-4 text-center text-zinc-400 dark:text-zinc-500">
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

      <h3 className="mt-6 text-sm font-semibold text-zinc-900 dark:text-zinc-100">FD data sources</h3>
      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
        One source per bank -- where its FD rates get scraped from. No scraper is wired up yet;
        "Refresh" just stamps today's date. A bank needs a source here before it can have rates below.
      </p>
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
              <th className="px-3 py-2 text-right font-medium text-zinc-600 dark:text-zinc-400" />
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100 bg-white dark:divide-zinc-800 dark:bg-zinc-950">
            {sources.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-4 text-center text-zinc-400 dark:text-zinc-500">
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
              />
            ))}
          </tbody>
        </table>
      </div>

      <form onSubmit={handleAddSource} className="mt-3 grid gap-3 sm:grid-cols-5 sm:items-end">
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
        <button
          type="submit"
          disabled={addingSource}
          className="rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900 sm:col-span-5"
        >
          {addingSource ? "Adding…" : "+ Add data source"}
        </button>
      </form>

      <h3 className="mt-6 text-sm font-semibold text-zinc-900 dark:text-zinc-100">FD rates</h3>
      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
        Tenure is a range (e.g. "46-60 days"), not a single value -- matches how banks actually
        publish FD rate cards. Ranges can't overlap for the same bank.
      </p>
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
                  </span>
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
    </section>
  );
}
