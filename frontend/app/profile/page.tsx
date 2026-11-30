import { InvestorProfilesSection } from "./InvestorProfilesSection";
import { MfHoldingsSection } from "./MfHoldingsSection";
import { OngoingSipsSection } from "./OngoingSipsSection";

export default function ProfilePage() {
  return (
    <main className="mx-auto max-w-5xl px-4 py-10">
      <h1 className="text-2xl font-semibold text-zinc-900 dark:text-zinc-50">Profile</h1>
      <p className="mt-2 max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
        Who&apos;s using the MF screener (e.g. you vs. your wife), and which bank is preferred for
        each person&apos;s FD comparisons.
      </p>
      <div className="mt-8 space-y-8">
        <InvestorProfilesSection />
        <MfHoldingsSection />
        <OngoingSipsSection />
      </div>
    </main>
  );
}
