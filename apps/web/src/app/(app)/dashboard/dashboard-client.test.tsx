// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { DashboardClient } from "./dashboard-client";

describe("DashboardClient", () => {
  it("passes the Shared marker through to project rows", () => {
    const markup = renderToStaticMarkup(
      <DashboardClient
        userName="Ada"
        userEmail="ada@example.com"
        projects={[{
          id: "shared-1", name: "Team", folderId: null, shared: true,
          createdAt: new Date("2026-01-01T00:00:00Z"),
        }]}
        bannerEnabled={false}
      />,
    );
    expect(markup).toContain("Shared");
  });
});
