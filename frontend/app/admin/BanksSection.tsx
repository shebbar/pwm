"use client";

import { useCallback, useEffect, useState } from "react";
import {
  addBanks,
  addFdRate,
  BANK_TYPE_LABELS,
  fetchBanks,
  fetchFdRates,
  isInsured,
  removeBank,
  removeFdRate,
  updateBank,
  updateFdRate,
  type Bank,
  type BankType,
  type FdRate,
} from "@/lib/api";

const BANK_TYPE_OPTIONS: BankType[] = ["large_bank", "small_bank", "nbfc"];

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

export function BanksSection() {
  const [banks, setBanks] = useState<Bank[]>([]);
  const [rates, setRates] = useState<FdRate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [newNames, setNewNames] = useState("");
  const [newType, setNewType] = useState<BankType>("large_bank");
  const [addingBank, setAddingBank] = useState(false);

  const [rateBankId, setRateBankId] = useState<number | "">("");
  const [rateTenure, setRateTenure] = useState("");
  const [rateValue, setRateValue] = useState("");
  const [addingRate, setAddingRate] = useState(false);

  const load = useCallback(async () => {
    try {
      const [bankRows, rateRows] = await Promise.all([fetchBanks(), fetchFdRates()]);
      setBanks(bankRows);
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

  const handleAddRate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (rateBankId === "") return;
    setAddingRate(true);
    setError(null);
    try {
      await addFdRate(rateBankId, Number(rateTenure), Number(rateValue));
      setRateTenure("");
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
      await removeFdRate(id);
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

  return (
    <section>
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Banks</h2>
      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
        The shared catalog of banks/NBFCs -- both her own and comparison-only entities. FD rates
        are entered manually here for now, one row per bank-tenure combination.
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

      <form
        onSubmit={handleAddBanks}
        className="mt-3 grid gap-3 sm:grid-cols-3 sm:items-end"
      >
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

      <h3 className="mt-6 text-sm font-semibold text-zinc-900 dark:text-zinc-100">FD rates</h3>
      <div className="mt-2 overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
        <table className="min-w-full divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
          <thead className="bg-zinc-50 dark:bg-zinc-900/50">
            <tr>
              <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                Bank
              </th>
              <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                Tenure (months)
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
                    title={
                      isInsured(r.bank_type)
                        ? "DICGC-insured up to Rs 5L"
                        : "Not DICGC-insured"
                    }
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      isInsured(r.bank_type)
                        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                        : "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                    }`}
                  >
                    {isInsured(r.bank_type) ? "Insured ≤ ₹5L" : "Not insured"}
                  </span>
                </td>
                <td className="px-3 py-2">{r.tenure_months}</td>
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
            {banks.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Tenure (months)
          </span>
          <input
            type="number"
            required
            min={1}
            value={rateTenure}
            onChange={(e) => setRateTenure(e.target.value)}
            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
          />
        </label>
        <label className="block">
          <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Rate (%)
          </span>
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
          className="rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900"
        >
          {addingRate ? "Adding…" : "+ Add rate"}
        </button>
      </form>
    </section>
  );
}
