import { AdminForm } from "./AdminForm";
import { BanksSection } from "./BanksSection";
import { DataSourcesSection } from "./DataSourcesSection";
import { InvestorProfilesSection } from "./InvestorProfilesSection";
import { MfUniverseSection } from "./MfUniverseSection";

export default function AdminPage() {
  return (
    <main className="mx-auto max-w-5xl px-4 py-10">
      <h1 className="text-2xl font-semibold text-zinc-900 dark:text-zinc-50">
        Admin
      </h1>
      <p className="mt-2 max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
        Set your investment buckets (corpus and return per bucket), inflation,
        lump sum inflows and outflows by age, and systematic withdrawal plans.
        All amounts are Rs Lakhs.
      </p>
      <div className="mt-8">
        <AdminForm />
      </div>
      {/* MF screener (design_considerations.txt, git-ignored) -- F1 data
          sources + F5.1 investor profiles. Separate components, not folded
          into AdminForm.tsx, which is already large. */}
      <div className="mt-8 space-y-8">
        <DataSourcesSection />
        <BanksSection />
        <MfUniverseSection />
        <InvestorProfilesSection />
      </div>
    </main>
  );
}
