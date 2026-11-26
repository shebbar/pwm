"use client";

import { useCallback, useEffect, useState } from "react";
import {
  fetchMfDataSource,
  refreshMfDataSource,
  updateMfDataSource,
  type MfDataSource,
} from "@/lib/api";

function daysSince(dateStr: string | null): number | null {
  if (!dateStr) return null;
  const diffMs = Date.now() - new Date(dateStr).getTime();
  return Math.floor(diffMs / (1000 * 60 * 60 * 24));
}

export function DataSourcesSection() {
  const [mf, setMf] = useState<MfDataSource | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [name, setName] = useState("");
  const [sourceUri, setSourceUri] = useState("");
  const [altUri, setAltUri] = useState("");
  const [cadence, setCadence] = useState("1");

  const load = useCallback(async () => {
    try {
      const mfSource = await fetchMfDataSource();
      setMf(mfSource);
      setName(mfSource.name ?? "");
      setSourceUri(mfSource.source_uri ?? "");
      setAltUri(mfSource.alt_uri ?? "");
      setCadence(String(mfSource.refresh_cadence_days));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load data source");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async () => {
    setError(null);
    try {
      await updateMfDataSource(name || null, sourceUri, altUri || null, Number(cadence));
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save MF source");
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      setMf(await refreshMfDataSource());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refresh failed");
    } finally {
      setRefreshing(false);
    }
  };

  const days = daysSince(mf?.last_refreshed_date ?? null);
  const cadenceDays = mf?.refresh_cadence_days ?? 1;
  const stale = days === null || days >= cadenceDays;

  return (
    <section>
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">MF data source</h2>
      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
        Where MF NAV data comes from, and how stale it is. FD sourcing is per-bank -- see the
        Banks section above. No scraper/fetcher is wired up yet -- "Refresh now" just stamps
        today's date, it doesn't pull real numbers.
      </p>

      {error && (
        <p className="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
          {error}
        </p>
      )}

      <div className="mt-4 max-w-md rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
        <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">MF data (AMFI)</p>
        {loading ? (
          <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">Loading…</p>
        ) : (
          <>
            <label className="mt-3 block">
              <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </label>
            <label className="mt-3 block">
              <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                Source URI
              </span>
              <input
                type="text"
                value={sourceUri}
                onChange={(e) => setSourceUri(e.target.value)}
                placeholder="https://..."
                className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </label>
            <label className="mt-3 block">
              <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                Alt URI (optional)
              </span>
              <input
                type="text"
                value={altUri}
                onChange={(e) => setAltUri(e.target.value)}
                className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </label>
            <label className="mt-3 block">
              <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                Refresh cadence (days)
              </span>
              <input
                type="number"
                min={1}
                value={cadence}
                onChange={(e) => setCadence(e.target.value)}
                className="mt-1 w-32 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </label>
            <button
              type="button"
              onClick={handleSave}
              className="mt-3 rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900"
            >
              Save
            </button>

            <div className="mt-4 flex items-center justify-between border-t border-zinc-200 pt-3 dark:border-zinc-800">
              <p
                className={`text-xs ${
                  stale ? "text-amber-700 dark:text-amber-400" : "text-zinc-500 dark:text-zinc-400"
                }`}
              >
                {mf?.last_refreshed_date
                  ? `Last refreshed ${mf.last_refreshed_date} (${days} day${days === 1 ? "" : "s"} ago)`
                  : "Never refreshed"}
                {stale && " — refresh recommended"}
              </p>
              <button
                type="button"
                disabled={refreshing}
                onClick={handleRefresh}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-60 ${
                  stale
                    ? "bg-amber-600 text-white hover:bg-amber-700"
                    : "border border-zinc-300 text-zinc-800 hover:bg-zinc-50 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900"
                }`}
              >
                {refreshing ? "Refreshing…" : "Refresh now"}
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
