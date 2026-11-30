"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  fetchDurationBands,
  fetchInvestorProfiles,
  fetchRiskAppetiteFigures,
  type DurationBand,
  type DurationBandKey,
  type InvestorProfile,
  type RiskAppetiteFigures,
} from "@/lib/api";

function formatLakhs(n: number): string {
  return new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(n);
}

function formatSigned(n: number): string {
  const formatted = formatLakhs(Math.abs(n));
  return n < 0 ? `-₹${formatted}L` : `+₹${formatted}L`;
}

// Curated fallback for "Not sure" (E2) -- a real agent-assisted duration
// conversation is future scope (design_considerations.md E2/E6, the
// agent is expected to grow into this); these two quick questions are
// the placeholder version, each mapping straight to one of the real
// duration bands rather than a separate heuristic.
const NOT_SURE_PROMPTS: { text: string; targetKey: DurationBandKey }[] = [
  {
    text: "There's a known expense or event coming up that will need this money.",
    targetKey: "1_2y",
  },
  {
    text: "It's just sitting as extra savings and I'd like to earn more on it.",
    targetKey: "gte_7y",
  },
];

function StateChip({ label, value }: { label: string; value: string | null }) {
  return (
    <span
      className={`rounded-full px-2.5 py-1 text-xs font-medium ${
        value
          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
          : "bg-zinc-100 text-zinc-400 dark:bg-zinc-900 dark:text-zinc-600"
      }`}
    >
      {label}: {value ?? "—"}
    </span>
  );
}

type RiskAppetiteKey = "conservative" | "moderate" | "aggressive";

const RISK_LABELS: Record<RiskAppetiteKey, string> = {
  conservative: "Conservative",
  moderate: "Moderate",
  aggressive: "Aggressive",
};

function RiskOptionCard({
  index,
  label,
  text,
  selected,
  disabled,
  onClick,
}: {
  index: number;
  label: string;
  text: string;
  selected: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`block w-full rounded-lg border p-3 text-left text-sm disabled:cursor-not-allowed disabled:opacity-50 ${
        selected
          ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
          : "border-zinc-300 text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900"
      }`}
    >
      <span className="font-semibold">
        {index}. {label}:
      </span>{" "}
      {text}
    </button>
  );
}

// When the benchmark's own worst historical window for a duration is
// still a net gain (its NAV history is only ~7 years deep -- see
// design_considerations.md E3 -- so no real down-market window has shown
// up yet for every duration), "principal may become only Rs X" would
// literally describe a gain, not a loss. Rather than hide or fudge that
// number, surface it honestly with this note instead of silently
// presenting a "may become only" framing that implies a loss which isn't
// actually in the data.
function principalNote(worstValueLakhs: number | null, amountLakhs: number): string | null {
  if (worstValueLakhs === null || worstValueLakhs < amountLakhs) return null;
  return "This benchmark's worst historical window for this duration was still a net gain, not a loss -- reflects its limited (~7yr) track record, not a guarantee against loss.";
}

export default function NewMfInvestmentPanel() {
  const [profiles, setProfiles] = useState<InvestorProfile[]>([]);
  const [bands, setBands] = useState<DurationBand[]>([]);
  const [loadingStatics, setLoadingStatics] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [profileId, setProfileId] = useState<number | "">("");
  const [amountInput, setAmountInput] = useState("");
  const [durationKey, setDurationKey] = useState<DurationBandKey | "">("");
  const [notSureOpen, setNotSureOpen] = useState(false);
  const [riskAppetiteKey, setRiskAppetiteKey] = useState<RiskAppetiteKey | "">("");

  const [figures, setFigures] = useState<RiskAppetiteFigures | null>(null);
  const [figuresLoading, setFiguresLoading] = useState(false);

  useEffect(() => {
    Promise.all([fetchInvestorProfiles(), fetchDurationBands()])
      .then(([p, b]) => {
        setProfiles(p);
        setBands(b);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load"))
      .finally(() => setLoadingStatics(false));
  }, []);

  const amountLakhs = Number(amountInput);
  const amountValid = amountInput.trim() !== "" && Number.isFinite(amountLakhs) && amountLakhs > 0;
  const selectedProfile = profiles.find((p) => p.id === profileId) ?? null;
  const selectedBand = bands.find((b) => b.key === durationKey) ?? null;

  useEffect(() => {
    const band = bands.find((b) => b.key === durationKey);
    if (!amountValid || !band) return;
    const months = band.months;
    let cancelled = false;
    async function run() {
      setFiguresLoading(true);
      setError(null);
      try {
        const f = await fetchRiskAppetiteFigures(amountLakhs, months);
        if (!cancelled) setFigures(f);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed to calculate");
      } finally {
        if (!cancelled) setFiguresLoading(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [amountValid, amountLakhs, durationKey, bands]);

  function pickDuration(key: DurationBandKey) {
    setDurationKey(key);
    setNotSureOpen(false);
    setRiskAppetiteKey("");
  }

  function handleAmountChange(value: string) {
    setAmountInput(value);
    setRiskAppetiteKey("");
  }

  return (
    <div className="mt-10 rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-950">
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">New MF Investment</h2>
      <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
        A guided flow for figuring out where to put a fixed amount you&apos;re ready to invest right
        now.
      </p>

      <div className="mt-4 flex flex-wrap gap-2">
        <StateChip label="Profile" value={selectedProfile?.name ?? null} />
        <StateChip label="Amount" value={amountValid ? `₹${formatLakhs(amountLakhs)}L` : null} />
        <StateChip label="Duration" value={selectedBand?.label ?? null} />
        <StateChip label="Risk" value={riskAppetiteKey ? RISK_LABELS[riskAppetiteKey] : null} />
      </div>

      {error && (
        <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
          {error}
        </p>
      )}

      {loadingStatics ? (
        <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">Loading…</p>
      ) : (
        <>
          <div className="mt-5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
            <label className="block max-w-sm">
              <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                Select your profile
              </span>
              <select
                value={profileId}
                onChange={(e) => setProfileId(e.target.value ? Number(e.target.value) : "")}
                className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                <option value="">Select a profile…</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {profiles.length === 0 && (
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                No profiles yet —{" "}
                <Link href="/profile" className="underline">
                  add one on the Profile page
                </Link>
                .
              </p>
            )}

            {profileId !== "" && (
              <label className="mt-4 block max-w-sm">
                <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                  Amount to invest (Rs Lakhs)
                </span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={amountInput}
                  onChange={(e) => handleAmountChange(e.target.value)}
                  placeholder="e.g. 5"
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </label>
            )}
          </div>

          {amountValid && (
            <div className="mt-5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
              <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                Do you have a duration in mind for this investment?
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {bands.map((b) => (
                  <button
                    key={b.key}
                    type="button"
                    onClick={() => pickDuration(b.key)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                      durationKey === b.key
                        ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                        : "border-zinc-300 text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
                    }`}
                  >
                    {b.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setNotSureOpen((s) => !s)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                    notSureOpen
                      ? "border-sky-600 bg-sky-50 text-sky-700 dark:border-sky-500 dark:bg-sky-950/40 dark:text-sky-300"
                      : "border-zinc-300 text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
                  }`}
                >
                  Not sure
                </button>
              </div>

              {notSureOpen && (
                <div className="mt-3 space-y-2 rounded-lg border border-sky-200 bg-sky-50 p-3 dark:border-sky-900 dark:bg-sky-950/30">
                  <p className="text-xs font-medium text-sky-800 dark:text-sky-300">
                    Which sounds more like you?
                  </p>
                  {NOT_SURE_PROMPTS.map((q) => (
                    <button
                      key={q.targetKey}
                      type="button"
                      onClick={() => pickDuration(q.targetKey)}
                      className="block w-full rounded-lg border border-sky-300 bg-white px-3 py-2 text-left text-xs text-sky-900 hover:bg-sky-100 dark:border-sky-700 dark:bg-sky-950/40 dark:text-sky-100 dark:hover:bg-sky-900/40"
                    >
                      {q.text}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {amountValid && selectedBand && figures && (
            <div className="mt-5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
              <p className="text-sm text-zinc-700 dark:text-zinc-300">
                You currently have this ₹{formatLakhs(amountLakhs)}L sitting in savings, earning{" "}
                {figures.savings_rate_pct}% and no hassle. It will become{" "}
                <span className="font-semibold text-zinc-900 dark:text-zinc-50">
                  ₹{formatLakhs(figures.base_return_lakhs)}L
                </span>{" "}
                over {selectedBand.label}. You can potentially earn higher via FDs or MFs.
              </p>
              <p className="mt-3 text-sm font-medium text-zinc-800 dark:text-zinc-200">
                Figuring out your risk appetite now. Which of these scenarios best match your goals?
              </p>
              <div className="mt-3 space-y-2">
                <RiskOptionCard
                  index={1}
                  label="Conservative"
                  selected={riskAppetiteKey === "conservative"}
                  disabled={figures.conservative_gain_lakhs === null}
                  onClick={() => setRiskAppetiteKey("conservative")}
                  text={
                    figures.conservative_gain_lakhs !== null
                      ? `I'm fine with earning an additional Rs ${formatLakhs(
                          figures.conservative_gain_lakhs
                        )} lakhs over savings, as long as gains are assured and the firm won't go bust.`
                      : "Not enough FD rate data for this duration."
                  }
                />
                <RiskOptionCard
                  index={2}
                  label="Moderate"
                  selected={riskAppetiteKey === "moderate"}
                  disabled={figures.moderate_gain_lakhs === null || figures.moderate_worst_value_lakhs === null}
                  onClick={() => setRiskAppetiteKey("moderate")}
                  text={
                    figures.moderate_gain_lakhs !== null && figures.moderate_worst_value_lakhs !== null
                      ? `Need an additional Rs ${formatLakhs(
                          figures.moderate_gain_lakhs
                        )} lakhs over savings, but I understand that my principal may become only Rs ${formatLakhs(
                          figures.moderate_worst_value_lakhs
                        )} lakhs as well.`
                      : "Not enough data for this duration."
                  }
                />
                <RiskOptionCard
                  index={3}
                  label="Aggressive"
                  selected={riskAppetiteKey === "aggressive"}
                  disabled={figures.aggressive_gain_lakhs === null || figures.aggressive_worst_value_lakhs === null}
                  onClick={() => setRiskAppetiteKey("aggressive")}
                  text={
                    figures.aggressive_gain_lakhs !== null && figures.aggressive_worst_value_lakhs !== null
                      ? `Need much more -- at least Rs ${formatLakhs(
                          figures.aggressive_gain_lakhs
                        )} lakhs over savings, ok to risk my principal becoming just Rs ${formatLakhs(
                          figures.aggressive_worst_value_lakhs
                        )} lakhs.`
                      : "Not enough data for this duration."
                  }
                />
              </div>
              {(principalNote(figures.moderate_worst_value_lakhs, amountLakhs) ||
                principalNote(figures.aggressive_worst_value_lakhs, amountLakhs)) && (
                <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
                  {principalNote(figures.aggressive_worst_value_lakhs, amountLakhs) ??
                    principalNote(figures.moderate_worst_value_lakhs, amountLakhs)}
                </p>
              )}
            </div>
          )}

          {amountValid && selectedBand && (
            <div className="mt-5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
              <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                Behind the scenes — figures used above
              </p>
              {figuresLoading ? (
                <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">Calculating…</p>
              ) : figures ? (
                <div className="mt-2 grid gap-2 text-sm sm:grid-cols-3">
                  <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                    <p className="text-xs font-medium text-zinc-500">Conservative (FD)</p>
                    <p className="mt-1 font-semibold text-zinc-900 dark:text-zinc-50">
                      {figures.conservative_gain_lakhs !== null
                        ? formatSigned(figures.conservative_gain_lakhs)
                        : "—"}
                    </p>
                    <p className="text-xs text-zinc-500">
                      gain vs. savings ({figures.savings_rate_pct}%)
                    </p>
                  </div>
                  <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                    <p className="text-xs font-medium text-zinc-500">Moderate</p>
                    <p className="mt-1 font-semibold text-zinc-900 dark:text-zinc-50">
                      {figures.moderate_gain_lakhs !== null ? formatSigned(figures.moderate_gain_lakhs) : "—"}
                      {" / "}
                      {figures.moderate_loss_lakhs !== null ? formatSigned(figures.moderate_loss_lakhs) : "—"}
                    </p>
                    <p className="text-xs text-zinc-500">gain / loss vs. savings</p>
                  </div>
                  <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                    <p className="text-xs font-medium text-zinc-500">
                      Aggressive ({figures.benchmark_fund_name ?? "equity"})
                    </p>
                    <p className="mt-1 font-semibold text-zinc-900 dark:text-zinc-50">
                      {figures.aggressive_gain_lakhs !== null
                        ? formatSigned(figures.aggressive_gain_lakhs)
                        : "—"}
                      {" / "}
                      {figures.aggressive_loss_lakhs !== null
                        ? formatSigned(figures.aggressive_loss_lakhs)
                        : "—"}
                    </p>
                    <p className="text-xs text-zinc-500">gain / loss vs. savings</p>
                  </div>
                </div>
              ) : (
                <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
                  Not enough data to calculate yet.
                </p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
