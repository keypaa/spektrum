// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const state = vi.hoisted(() => ({
  principal: null as null | Record<string, unknown>,
  redirects: [] as string[],
  forbidden: false,
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => { state.redirects.push(url); throw new Error("REDIRECT:" + url); },
}));

vi.mock("@/lib/access", () => ({ resolvePrincipal: async () => state.principal }));
vi.mock("@/lib/projects", () => ({
  listAccessibleProjects: async () => [
    { id: "owned-1", name: "Mine", folderId: null, createdAt: new Date("2026-01-01T00:00:00Z") },
    { id: "shared-1", name: "Team", folderId: null, createdAt: new Date("2026-01-02T00:00:00Z"), shared: true },
  ],
}));
vi.mock("@spektrum/db", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ name: "Ada Lovelace" }] }) }) }) },
}));
vi.mock("./dashboard/dashboard-client", () => ({
  DashboardClient: ({ projects }: { projects: Array<{ id: string; shared?: boolean }> }) => (
    <div data-testid="dashboard-client">{projects.map((p) => <span key={p.id} data-shared={String(Boolean(p.shared))}>{p.id}</span>)}</div>
  ),
}));

import DashboardPage from "./page";

beforeEach(() => {
  vi.clearAllMocks();
  state.principal = { kind: "user", id: "u1", role: "owner" };
  state.redirects = [];
  state.forbidden = false;
});

describe("DashboardPage", () => {
  it("shows accessible projects with a Shared marker for members", async () => {
    const markup = renderToStaticMarkup(await DashboardPage());
    expect(markup).toContain('data-testid="dashboard-client"');
    expect(markup).toContain('data-shared="true"');
    expect(markup).toContain('data-shared="false"');
  });

  it("redirects a guest without an account to /login", async () => {
    state.principal = { kind: "guest", id: "guest-abc", projectId: "p1", displayName: "Guest ABCD", colour: "#e0567b" };
    await expect(DashboardPage()).rejects.toThrow("REDIRECT:/login?from=%2F");
  });
});
