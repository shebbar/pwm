"use client";

/** Collapsed by default -- these lists (banks, sources, rates, funds)
 *  grow large and most visits only need one open at a time, not all
 *  dumped on screen. Native <details> rather than a useState toggle: no
 *  extra state to wire per section. Shared across admin sections -- first
 *  built for BanksSection.tsx, moved here once a second file needed it. */
export function CollapsibleSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <details className="group mt-6 [&:not(:first-of-type)]:border-t [&:not(:first-of-type)]:border-zinc-200 [&:not(:first-of-type)]:pt-6 dark:[&:not(:first-of-type)]:border-zinc-800">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
        <span className="inline-block text-zinc-400 transition-transform group-open:rotate-90 dark:text-zinc-500">
          ▶
        </span>
        {title}
      </summary>
      {description && (
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{description}</p>
      )}
      <div className="mt-3">{children}</div>
    </details>
  );
}
