// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/auth/client", () => ({
  authClient: { signOut: vi.fn(async () => {}) },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/components/settings/settings-modal-host", () => ({
  useSettingsModal: () => ({ open: vi.fn() }),
}));

import { AccountMenu } from "./account-menu";

// Radix's popper uses ResizeObserver and pointer capture in jsdom.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;

if (!HTMLElement.prototype.hasPointerCapture) {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
}
if (!HTMLElement.prototype.scrollIntoView) {
  HTMLElement.prototype.scrollIntoView = () => {};
}

function renderMenu() {
  render(
    <AccountMenu
      userEmail="ada@example.com"
      trigger={<button type="button">Account</button>}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AccountMenu feedback wiring", () => {
  it("opens the feedback dialog from Give feedback", async () => {
    renderMenu();
    await userEvent.click(screen.getByRole("button", { name: "Account" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Give feedback" }));

    expect(await screen.findByRole("dialog", { name: "Give feedback" })).toBeTruthy();
    expect(
      screen.getByText("Tell the Spektrum team what worked or what needs improvement."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send feedback" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
  });

  it("still opens Keyboard shortcuts without opening feedback", async () => {
    renderMenu();
    await userEvent.click(screen.getByRole("button", { name: "Account" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Keyboard shortcuts" }));

    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Give feedback" })).toBeNull();
  });
});
