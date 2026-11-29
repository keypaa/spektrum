import type { ReactElement } from "react";

// Dashboard Suspense fallback (Next 16 loading.tsx convention). The outer box
// mirrors DashboardClient exactly — the same h-screen flex column, app padding
// and card geometry — so streaming the real page in does not shift layout.
export default function Loading(): ReactElement {
  return (
    <div
      data-testid="dashboard-loading"
      className="flex h-screen flex-col bg-bg-app p-2 text-fg-primary"
    >
      {/* No banner offset here: the real client applies mt-[1.735px] only when
          the shutdown banner is hidden. Hard-coding it would shift the card
          when the banner is visible and the real page swaps in. */}
      <main className="ml-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-dashboard-card-bg">
        <div className="h-11 flex-none animate-pulse border-b border-[color:var(--project-list-divider)] bg-bg-secondary/50" />
        <div className="flex-1 animate-pulse p-2">
          {[0, 1, 2, 3, 4].map((row) => (
            <div
              key={row}
              className="mb-2 h-12 rounded-lg bg-bg-tertiary last:mb-0"
            />
          ))}
        </div>
      </main>
      <div className="ml-2 h-9 w-48 flex-none animate-pulse self-end rounded-full bg-bg-secondary/70" />
    </div>
  );
}
