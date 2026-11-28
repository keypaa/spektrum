// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const state = vi.hoisted(() => ({
  principal: null as null | Record<string, unknown>,
  preferenceCalls: [] as string[],
  redirects: [] as string[],
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => { state.redirects.push(url); throw new Error("REDIRECT:" + url); },
}));

vi.mock("@/lib/access", () => ({
  resolvePrincipal: async () => state.principal,
  isGuestPrincipal: (principal: { kind: string }) => principal.kind === "guest",
}));
vi.mock("@/lib/preferences", () => ({
  getPreferences: async (id: string) => { state.preferenceCalls.push(id); return { interfaceTheme: "dark" }; },
}));
vi.mock("@/components/preferences-provider", () => ({
  PreferencesProvider: ({ initial, children }: { initial: { interfaceTheme: string }; children: React.ReactNode }) => (
    <div data-testid="preferences" data-theme={initial.interfaceTheme}>{children}</div>
  ),
}));
vi.mock("@/components/settings/settings-modal-host", () => ({
  SettingsModalHost: ({ children }: { children: React.ReactNode }) => <div data-testid="settings-host">{children}</div>,
}));

import AppLayout from "./layout";

const layout = () => AppLayout({ children: <span data-testid="child" /> });

beforeEach(() => {
  vi.clearAllMocks();
  state.principal = { kind: "guest", id: "guest-abc", projectId: "p1", displayName: "Guest ABCD", colour: "#e0567b" };
  state.preferenceCalls = [];
  state.redirects = [];
});

describe("AppLayout", () => {
  it("wraps guests in shared-default preferences without a DB read or settings host", async () => {
    const markup = renderToStaticMarkup(await layout());
    expect(markup).toContain('data-testid="preferences"');
    expect(markup).toContain('data-testid="child"');
    expect(markup).not.toContain('data-testid="settings-host"');
    expect(state.preferenceCalls).toEqual([]);
  });

  it("keeps DB-backed preferences and the settings host for registered users", async () => {
    state.principal = { kind: "user", id: "u1", role: "owner" };
    const markup = renderToStaticMarkup(await layout());
    expect(markup).toContain('data-testid="settings-host"');
    expect(state.preferenceCalls).toEqual(["u1"]);
    expect(markup).toContain('data-theme="dark"');
  });

  it("redirects an unauthenticated visitor to /login", async () => {
    state.principal = null;
    await expect(layout()).rejects.toThrow("REDIRECT:/login");
  });
});
