import { BanksSection } from "./BanksSection";
import { DataSourcesSection } from "./DataSourcesSection";
import { MfUniverseSection } from "./MfUniverseSection";

export default function FinancialDataSetupPage() {
  return (
    <main className="mx-auto max-w-5xl px-4 py-10">
      <h1 className="text-2xl font-semibold text-zinc-900 dark:text-zinc-50">
        Financial Data Setup
      </h1>
      <p className="mt-2 max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
        The shared catalogs behind FD and MF comparisons -- banks, their FD data sources and
        rates, the MF NAV feed, and the curated mutual fund universe.
      </p>
      <div className="mt-8 space-y-8">
        <BanksSection />
        <DataSourcesSection />
        <MfUniverseSection />
      </div>
    </main>
  );
}
