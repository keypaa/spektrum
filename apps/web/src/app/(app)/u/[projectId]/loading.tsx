import type { CSSProperties, ReactElement } from "react";

// Editor Suspense fallback (Next 16 loading.tsx convention). It reuses the
// EditorClient root grid and its default --sidebar-width / --right-pane-width
// values (view-controls.tsx) so the three columns keep their measured widths
// while the Monaco/PDF client bundle streams in.
const GRID_VARS = {
  "--sidebar-width": "442px",
  "--right-pane-width": "677px",
} as CSSProperties;

export default function Loading(): ReactElement {
  return (
    <div
      data-testid="editor-loading"
      style={GRID_VARS}
      className="grid h-screen grid-cols-[var(--sidebar-width)_minmax(480px,1fr)_var(--right-pane-width)] overflow-hidden pr-4"
    >
      <div className="min-h-0 min-w-0 animate-pulse bg-bg-sidepanel p-2">
        <div className="h-8 rounded-md bg-bg-tertiary" />
        <div className="mt-3 h-4 w-3/4 rounded bg-bg-tertiary" />
      </div>
      <div className="flex min-h-0 min-w-0 flex-col bg-bg-code p-2">
        <div className="h-9 flex-none animate-pulse rounded-lg bg-bg-tertiary" />
        <div className="mt-2 min-h-0 flex-1 animate-pulse rounded-lg bg-bg-secondary/40" />
      </div>
      <div className="min-h-0 min-w-0 animate-pulse bg-bg-code p-2">
        <div className="h-full rounded-lg bg-bg-secondary/40" />
      </div>
    </div>
  );
}
