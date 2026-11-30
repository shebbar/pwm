"use client";

import { useCallback, useEffect, useState } from "react";
import { CollapsibleSection } from "@/components/CollapsibleSection";
import {
  fetchMfDataSource,
  refreshMfDataSource,
  updateMfDataSource,
  type MfDataSource,
} from "@/lib/api";

// There's no scheduler in this app -- "Refresh now" below is the only
// way AMFI's NAVAll.txt feed actually gets pulled, so this is a
// one-click, do-everything action: fetch once, match every curated
// fund's scheme code, then recompute returns/current_value for exactly
// the funds that got a new NAV row. See refreshMfDataSource (data.ts).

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
  const [refreshResult, setRefreshResult] = useState<string | null>(null);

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
    setRefreshResult(null);
    try {
      const result = await refreshMfDataSource();
      setMf(result);
      setRefreshResult(
        `Matched ${result.funds_matched} fund${result.funds_matched === 1 ? "" : "s"} in today's AMFI feed, added ${result.funds_updated} new NAV row${result.funds_updated === 1 ? "" : "s"}.`
      );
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
      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
          {error}
        </p>
      )}

      <CollapsibleSection
        title="MF data source"
        description={
          'Where MF NAV data comes from, and how stale it is. FD sourcing is per-bank -- see the Banks section above. "Refresh now" fetches AMFI\'s NAVAll.txt and updates every fund already in the MF universe catalog.'
        }
      >
      <div className="max-w-md rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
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
            {refreshResult && (
              <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-400">{refreshResult}</p>
            )}
          </>
        )}
      </div>
      </CollapsibleSection>
    </section>
  );
}
