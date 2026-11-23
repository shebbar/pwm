"use client";

import { useCallback, useEffect, useState } from "react";
import {
  fetchFdDataSource,
  fetchMfDataSource,
  refreshFdDataSource,
  refreshMfDataSource,
  updateFdDataSourceUri,
  updateMfDataSourceUri,
  type DataSource,
} from "@/lib/api";

const STALE_AFTER_DAYS = 60;

function daysSince(dateStr: string | null): number | null {
  if (!dateStr) return null;
  const diffMs = Date.now() - new Date(dateStr).getTime();
  return Math.floor(diffMs / (1000 * 60 * 60 * 24));
}

function SourceRow({
  label,
  source,
  loading,
  refreshing,
  onSaveUri,
  onRefresh,
}: {
  label: string;
  source: DataSource | null;
  loading: boolean;
  refreshing: boolean;
  onSaveUri: (uri: string) => void;
  onRefresh: () => void;
}) {
  const [uri, setUri] = useState("");

  useEffect(() => {
    setUri(source?.source_uri ?? "");
  }, [source?.source_uri]);

  const days = daysSince(source?.last_refreshed_date ?? null);
  const stale = days === null || days >= STALE_AFTER_DAYS;

  return (
    <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">{label}</p>
      {loading ? (
        <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">Loading…</p>
      ) : (
        <>
          <label className="mt-3 block">
            <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
              Source URI
            </span>
            <div className="mt-1 flex gap-2">
              <input
                type="text"
                value={uri}
                onChange={(e) => setUri(e.target.value)}
                placeholder="https://..."
                className="flex-1 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
              <button
                type="button"
                onClick={() => onSaveUri(uri)}
                className="rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900"
              >
                Save
              </button>
            </div>
          </label>

          <div className="mt-3 flex items-center justify-between">
            <p
              className={`text-xs ${
                stale
                  ? "text-amber-700 dark:text-amber-400"
                  : "text-zinc-500 dark:text-zinc-400"
              }`}
            >
              {source?.last_refreshed_date
                ? `Last refreshed ${source.last_refreshed_date} (${days} day${days === 1 ? "" : "s"} ago)`
                : "Never refreshed"}
              {stale && " — refresh recommended"}
            </p>
            <button
              type="button"
              disabled={refreshing}
              onClick={onRefresh}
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
  );
}

export function DataSourcesSection() {
  const [fd, setFd] = useState<DataSource | null>(null);
  const [mf, setMf] = useState<DataSource | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshingFd, setRefreshingFd] = useState(false);
  const [refreshingMf, setRefreshingMf] = useState(false);

  const load = useCallback(async () => {
    try {
      const [fdSource, mfSource] = await Promise.all([fetchFdDataSource(), fetchMfDataSource()]);
      setFd(fdSource);
      setMf(mfSource);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load data sources");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveFdUri = async (uri: string) => {
    setError(null);
    try {
      await updateFdDataSourceUri(uri);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save FD source");
    }
  };

  const handleSaveMfUri = async (uri: string) => {
    setError(null);
    try {
      await updateMfDataSourceUri(uri);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save MF source");
    }
  };

  const handleRefreshFd = async () => {
    setRefreshingFd(true);
    setError(null);
    try {
      setFd(await refreshFdDataSource());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refresh failed");
    } finally {
      setRefreshingFd(false);
    }
  };

  const handleRefreshMf = async () => {
    setRefreshingMf(true);
    setError(null);
    try {
      setMf(await refreshMfDataSource());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refresh failed");
    } finally {
      setRefreshingMf(false);
    }
  };

  return (
    <section>
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Data sources</h2>
      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
        Where FD and MF data comes from, and how stale it is. No scraper is wired up yet --
        "Refresh now" just stamps today's date for now, it doesn't pull real numbers.
      </p>

      {error && (
        <p className="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
          {error}
        </p>
      )}

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <SourceRow
          label="FD rates"
          source={fd}
          loading={loading}
          refreshing={refreshingFd}
          onSaveUri={handleSaveFdUri}
          onRefresh={handleRefreshFd}
        />
        <SourceRow
          label="MF data"
          source={mf}
          loading={loading}
          refreshing={refreshingMf}
          onSaveUri={handleSaveMfUri}
          onRefresh={handleRefreshMf}
        />
      </div>
    </section>
  );
}
