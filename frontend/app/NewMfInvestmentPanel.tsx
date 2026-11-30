// Entry point for the upcoming conversational flow: "I have a fixed
// amount to invest right now -- where should it go?" (lump sum vs. SIP,
// split across equity/hybrid/fixed income). Intentionally just a static
// intro card for now -- the actual flow isn't designed yet, so a
// functional-looking button that goes nowhere would be worse than an
// honest "coming soon" placeholder. The agent panel below this is
// expected to grow into the thing that actually answers these
// questions (alongside its existing retirement-projection role), not a
// separate agent.
export default function NewMfInvestmentPanel() {
  return (
    <div className="mt-10 rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-950">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
          New MF Investment
        </h2>
        <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-sky-800 dark:bg-sky-950/50 dark:text-sky-300">
          Coming soon
        </span>
      </div>
      <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
        A guided flow for figuring out where to put a fixed amount you&apos;re
        ready to invest right now -- lump sum vs. SIP, and how to split it
        across equity, hybrid, and fixed income.
      </p>
    </div>
  );
}
