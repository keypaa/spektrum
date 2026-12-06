// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/auth/client", () => ({
  authClient: { signIn: { email: vi.fn(), social: vi.fn() } },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import LoginForm from "./login-form";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("LoginForm signup link", () => {
  it("does not show a Create account link when public signup is disabled", () => {
    render(
      <LoginForm
        publicSignupEnabled={false}
        googleEnabled={false}
        githubEnabled={false}
      />,
    );
    expect(screen.queryByRole("link", { name: /create account/i })).toBeNull();
  });

  it("shows the invite signup link while public signup is closed", () => {
    render(
      <LoginForm
        publicSignupEnabled={false}
        inviteValid
        signupHref="/signup?invite=tok"
        googleEnabled={false}
        githubEnabled={false}
      />,
    );
    const link = screen.getByRole("link", { name: /create account/i });
    expect(link.getAttribute("href")).toBe("/signup?invite=tok");
  });

  it("links to /signup when public signup is enabled", () => {
    render(
      <LoginForm
        publicSignupEnabled
        googleEnabled={false}
        githubEnabled={false}
      />,
    );
    const link = screen.getByRole("link", { name: /create account/i });
    expect(link.getAttribute("href")).toBe("/signup");
  });
});
