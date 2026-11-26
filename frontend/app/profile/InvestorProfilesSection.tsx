"use client";

import { useCallback, useEffect, useState } from "react";
import {
  addInvestorProfile,
  fetchBanks,
  fetchBanksForProfile,
  fetchInvestorProfiles,
  removeInvestorProfile,
  setBanksForProfile,
  type Bank,
  type InvestorGender,
  type InvestorProfile,
} from "@/lib/api";

export function InvestorProfilesSection() {
  const [profiles, setProfiles] = useState<InvestorProfile[]>([]);
  const [banks, setBanks] = useState<Bank[]>([]);
  const [selectedId, setSelectedId] = useState<number | "">("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [newName, setNewName] = useState("");
  const [newGender, setNewGender] = useState<InvestorGender | "">("");
  const [addingProfile, setAddingProfile] = useState(false);
  const [showNewForm, setShowNewForm] = useState(false);

  const [preferredBankId, setPreferredBankId] = useState<number | "">("");
  const [additionalBankIds, setAdditionalBankIds] = useState<number[]>([]);
  const [savingBanks, setSavingBanks] = useState(false);
  const [loadingBanks, setLoadingBanks] = useState(false);

  const loadProfiles = useCallback(async () => {
    try {
      const [profileRows, bankRows] = await Promise.all([fetchInvestorProfiles(), fetchBanks()]);
      setProfiles(profileRows);
      setBanks(bankRows);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load profiles");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  const loadProfileBanks = useCallback(async (profileId: number) => {
    setLoadingBanks(true);
    try {
      const rows = await fetchBanksForProfile(profileId);
      const preferred = rows.find((r) => r.is_preferred);
      setPreferredBankId(preferred?.bank_id ?? "");
      setAdditionalBankIds(rows.filter((r) => !r.is_preferred).map((r) => r.bank_id));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load profile's banks");
    } finally {
      setLoadingBanks(false);
    }
  }, []);

  useEffect(() => {
    if (selectedId !== "") void loadProfileBanks(selectedId);
  }, [selectedId, loadProfileBanks]);

  const handleAddProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newGender === "") return;
    setAddingProfile(true);
    setError(null);
    try {
      await addInvestorProfile(newName, newGender);
      setNewName("");
      setNewGender("");
      setShowNewForm(false);
      await loadProfiles();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Add profile failed");
    } finally {
      setAddingProfile(false);
    }
  };

  const handleRemoveProfile = async () => {
    if (selectedId === "") return;
    setError(null);
    try {
      await removeInvestorProfile(selectedId);
      setSelectedId("");
      await loadProfiles();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Remove profile failed");
    }
  };

  const toggleAdditional = (bankId: number) => {
    setAdditionalBankIds((ids) =>
      ids.includes(bankId) ? ids.filter((id) => id !== bankId) : [...ids, bankId]
    );
  };

  const handleSaveBanks = async () => {
    if (selectedId === "") return;
    setSavingBanks(true);
    setError(null);
    try {
      await setBanksForProfile(
        selectedId,
        preferredBankId === "" ? null : preferredBankId,
        additionalBankIds
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSavingBanks(false);
    }
  };

  if (loading) {
    return (
      <section>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Investor profiles
        </h2>
        <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">Loading…</p>
      </section>
    );
  }

  return (
    <section>
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
        Investor profiles
      </h2>
      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
        Who's using the MF screener (e.g. you vs. your wife) and which banks each person is
        willing to use for FD comparisons.
      </p>

      {error && (
        <p className="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
          {error}
        </p>
      )}

      <label className="mt-4 block max-w-sm">
        <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Profile</span>
        <select
          value={selectedId}
          onChange={(e) => setSelectedId(e.target.value ? Number(e.target.value) : "")}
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

      <div className="mt-2 flex gap-3">
        <button
          type="button"
          onClick={() => setShowNewForm((s) => !s)}
          className="text-xs font-medium text-zinc-600 hover:underline dark:text-zinc-400"
        >
          {showNewForm ? "Cancel" : "+ New profile"}
        </button>
        {selectedId !== "" && (
          <button
            type="button"
            onClick={handleRemoveProfile}
            className="text-xs font-medium text-red-700 hover:underline dark:text-red-400"
          >
            Remove this profile
          </button>
        )}
      </div>

      {showNewForm && (
        <form onSubmit={handleAddProfile} className="mt-3 flex max-w-lg gap-2">
          <input
            type="text"
            required
            placeholder="Name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            className="flex-1 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
          />
          <select
            required
            value={newGender}
            onChange={(e) => setNewGender(e.target.value as InvestorGender | "")}
            className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
          >
            <option value="">Gender…</option>
            <option value="male">Male</option>
            <option value="female">Female</option>
          </select>
          <button
            type="submit"
            disabled={addingProfile}
            className="rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900"
          >
            {addingProfile ? "Creating…" : "Create"}
          </button>
        </form>
      )}

      {selectedId !== "" && (
        <div className="mt-6 border-t border-zinc-200 pt-4 dark:border-zinc-800">
          {loadingBanks ? (
            <p className="text-sm text-zinc-500 dark:text-zinc-400">Loading banks…</p>
          ) : banks.length === 0 ? (
            <p className="text-sm text-zinc-500 dark:text-zinc-400">
              No banks in the catalog yet -- add some in the Banks section above first.
            </p>
          ) : (
            <>
              <label className="block max-w-sm">
                <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                  Preferred bank
                </span>
                <select
                  value={preferredBankId}
                  onChange={(e) =>
                    setPreferredBankId(e.target.value ? Number(e.target.value) : "")
                  }
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                >
                  <option value="">None</option>
                  {banks.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
                <span className="mt-1 block text-xs text-zinc-500 dark:text-zinc-400">
                  Feeds the single baseline FD rate used for comparison.
                </span>
              </label>

              <fieldset className="mt-4">
                <legend className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                  Additional banks (no new KYC needed, not the comparison baseline)
                </legend>
                <div className="mt-2 grid max-w-sm gap-1">
                  {banks.map((b) => {
                    const isPreferred = b.id === preferredBankId;
                    return (
                      <label
                        key={b.id}
                        className={`flex items-center gap-2 text-sm ${
                          isPreferred ? "text-zinc-400 dark:text-zinc-600" : "text-zinc-800 dark:text-zinc-200"
                        }`}
                      >
                        <input
                          type="checkbox"
                          disabled={isPreferred}
                          checked={isPreferred || additionalBankIds.includes(b.id)}
                          onChange={() => toggleAdditional(b.id)}
                        />
                        {b.name}
                        {isPreferred && " (preferred)"}
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              <button
                type="button"
                disabled={savingBanks}
                onClick={handleSaveBanks}
                className="mt-4 rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white"
              >
                {savingBanks ? "Saving…" : "Save"}
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
