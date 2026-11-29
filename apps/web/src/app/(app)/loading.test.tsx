import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import DashboardLoading from "./loading";

const markup = renderToStaticMarkup(<DashboardLoading />);

describe("dashboard loading skeleton", () => {
  it("keeps the dashboard's screen-height app-root measurements", () => {
    // The loading boundary must occupy exactly the same box as DashboardClient
    // so the shell does not jump when the real page streams in.
    expect(markup).toContain('data-testid="dashboard-loading"');
    expect(markup).toContain(
      'class="flex h-screen flex-col bg-bg-app p-2 text-fg-primary"',
    );
    expect(markup).toContain("bg-dashboard-card-bg");
    expect(markup).toContain("min-h-0");
    expect(markup).toContain("flex-1");
  });

  it("renders themed animated placeholder blocks instead of real content", () => {
    expect(markup).toContain("animate-pulse");
    expect(markup).toContain("bg-bg-tertiary");
    // A skeleton must never look like a populated project list.
    expect(markup).not.toContain('data-testid="dashboard-client"');
    expect(markup).not.toContain("Your Projects");
  });
});
