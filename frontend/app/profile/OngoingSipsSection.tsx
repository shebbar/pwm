"use client";

import { useCallback, useEffect, useState } from "react";
import { CollapsibleSection } from "@/components/CollapsibleSection";
import {
  createOngoingSip,
  fetchInvestorProfiles,
  fetchMfHoldingsForProfile,
  fetchOngoingSipsForProfile,
  recordSipInstallment,
  type InvestorProfile,
  type MfHolding,
  type OngoingSip,
} from "@/lib/api";

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function holdingLabel(h: MfHolding): string {
  return `${h.fund_name} (${h.is_direct ? "Direct" : "Regular"})`;
}

function RecordInstallmentRow({
  sip,
  onRecord,
}: {
  sip: OngoingSip;
  onRecord: (sipId: number, paymentDate: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [paymentDate, setPaymentDate] = useState(todayIso());
  const [saving, setSaving] = useState(false);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-lg border border-zinc-300 px-2 py-1 text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900"
      >
        Add/record next month SIP
      </button>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <input
        type="date"
        value={paymentDate}
        onChange={(e) => setPaymentDate(e.target.value)}
        className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
      />
      <button
        type="button"
        disabled={saving}
        onClick={async () => {
          setSaving(true);
          try {
            await onRecord(sip.id, paymentDate);
            setOpen(false);
          } finally {
            setSaving(false);
          }
        }}
        className="rounded-lg bg-zinc-900 px-2 py-1 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900"
      >
        {saving ? "Saving…" : "Save"}
      </button>
      <button
        type="button"
        onClick={() => setOpen(false)}
        className="px-2 py-1 text-xs font-medium text-zinc-500 hover:underline dark:text-zinc-400"
      >
        Cancel
      </button>
    </div>
  );
}

export function OngoingSipsSection() {
  const [profiles, setProfiles] = useState<InvestorProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<number | "">("");
  const [holdings, setHoldings] = useState<MfHolding[]>([]);
  const [sips, setSips] = useState<OngoingSip[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingSips, setLoadingSips] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [mfHoldingsId, setMfHoldingsId] = useState<number>(0);
  const [monthlyAmount, setMonthlyAmount] = useState("");
  const [startDate, setStartDate] = useState(todayIso());
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      setProfiles(await fetchInvestorProfiles());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const loadForProfile = useCallback(async (profileId: number) => {
    setLoadingSips(true);
    try {
      const [holdingRows, sipRows] = await Promise.all([
        fetchMfHoldingsForProfile(profileId),
        fetchOngoingSipsForProfile(profileId),
      ]);
      setHoldings(holdingRows);
      setSips(sipRows);
      setMfHoldingsId((id) => id || holdingRows[0]?.id || 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load SIPs");
    } finally {
      setLoadingSips(false);
    }
  }, []);

  useEffect(() => {
    if (selectedProfileId !== "") void loadForProfile(selectedProfileId);
  }, [selectedProfileId, loadForProfile]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedProfileId === "" || !mfHoldingsId) return;
    setAdding(true);
    setError(null);
    try {
      await createOngoingSip(selectedProfileId, mfHoldingsId, Number(monthlyAmount), startDate);
      setMonthlyAmount("");
      setStartDate(todayIso());
      await loadForProfile(selectedProfileId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to set up SIP");
    } finally {
      setAdding(false);
    }
  };

  const handleRecord = async (sipId: number, paymentDate: string) => {
    if (selectedProfileId === "") return;
    setError(null);
    try {
      await recordSipInstallment(sipId, paymentDate);
      await loadForProfile(selectedProfileId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to record installment");
    }
  };

  if (loading) {
    return (
      <section>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Ongoing SIPs</h2>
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
        title="Ongoing SIPs"
        description="Recurring SIP plans against your existing holdings. Add a fund to MF holdings first -- a SIP attaches to a holding, it can't create one."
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

        {selectedProfileId !== "" && holdings.length === 0 && !loadingSips && (
          <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">
            No holdings yet for this profile -- add one in MF holdings above first.
          </p>
        )}

        {selectedProfileId !== "" && holdings.length > 0 && (
          <div className="mt-4">
            <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
              <table className="min-w-full divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
                <thead className="bg-zinc-50 dark:bg-zinc-900/50">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">Fund</th>
                    <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                      Monthly amount (L)
                    </th>
                    <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                      Total SIP so far (L)
                    </th>
                    <th className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400">
                      Next due date
                    </th>
                    <th className="px-3 py-2 text-right font-medium text-zinc-600 dark:text-zinc-400" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 bg-white dark:divide-zinc-800 dark:bg-zinc-950">
                  {loadingSips ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-4 text-center text-zinc-400 dark:text-zinc-500">
                        Loading…
                      </td>
                    </tr>
                  ) : sips.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-4 text-center text-zinc-400 dark:text-zinc-500">
                        No ongoing SIPs yet for this profile.
                      </td>
                    </tr>
                  ) : (
                    sips.map((s) => (
                      <tr key={s.id}>
                        <td className="px-3 py-2">
                          {s.fund_name} <span className="text-zinc-500 dark:text-zinc-400">({s.is_direct ? "Direct" : "Regular"})</span>
                        </td>
                        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">
                          {Number(s.monthly_amount).toFixed(2)}
                        </td>
                        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">
                          {Number(s.total_sip_so_far).toFixed(2)}
                        </td>
                        <td className="px-3 py-2 text-zinc-500 dark:text-zinc-400">{s.next_due_date}</td>
                        <td className="px-3 py-2 text-right">
                          <RecordInstallmentRow sip={s} onRecord={handleRecord} />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <h3 className="mt-6 text-sm font-semibold text-zinc-900 dark:text-zinc-100">Set up a new SIP</h3>
            <form onSubmit={handleCreate} className="mt-2 grid gap-3 sm:grid-cols-4 sm:items-end">
              <label className="block">
                <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Fund</span>
                <select
                  value={mfHoldingsId}
                  onChange={(e) => setMfHoldingsId(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                >
                  {holdings.map((h) => (
                    <option key={h.id} value={h.id}>
                      {holdingLabel(h)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                  Monthly amount (Rs Lakhs)
                </span>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={monthlyAmount}
                  onChange={(e) => setMonthlyAmount(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Start date</span>
                <input
                  type="date"
                  required
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </label>
              <button
                type="submit"
                disabled={adding}
                className="rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900"
              >
                {adding ? "Setting up…" : "+ Set up SIP"}
              </button>
            </form>
          </div>
        )}
      </CollapsibleSection>
    </section>
  );
}
