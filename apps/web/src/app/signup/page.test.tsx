// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

type SignupFormProps = {
  publicSignupEnabled: boolean;
  googleEnabled: boolean;
  githubEnabled: boolean;
};

const { SignupForm } = vi.hoisted(() => ({
  SignupForm: vi.fn((_props: SignupFormProps) => null),
}));

vi.mock("./signup-form", () => ({ default: SignupForm }));

import SignupPage from "./page";

const originalEnv = { ...process.env };

afterEach(() => {
  cleanup();
  SignupForm.mockClear();
  process.env = { ...originalEnv };
});

function props(): SignupFormProps {
  return SignupForm.mock.calls[0]![0];
}

describe("SignupPage env wiring", () => {
  it("is closed and hides every provider with a clean environment", () => {
    delete process.env.ALLOW_PUBLIC_SIGNUP;
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.GITHUB_CLIENT_ID;
    delete process.env.GITHUB_CLIENT_SECRET;
    render(<SignupPage />);
    expect(props()).toEqual({
      publicSignupEnabled: false,
      googleEnabled: false,
      githubEnabled: false,
    });
  });

  it("opens only when ALLOW_PUBLIC_SIGNUP is exactly \"true\"", () => {
    process.env.ALLOW_PUBLIC_SIGNUP = "true";
    render(<SignupPage />);
    expect(props().publicSignupEnabled).toBe(true);

    SignupForm.mockClear();
    process.env.ALLOW_PUBLIC_SIGNUP = "false";
    render(<SignupPage />);
    expect(props().publicSignupEnabled).toBe(false);
  });

  it("enables Google only when both credentials are present", () => {
    process.env.GOOGLE_CLIENT_ID = "id";
    render(<SignupPage />);
    expect(props().googleEnabled).toBe(false);

    SignupForm.mockClear();
    process.env.GOOGLE_CLIENT_SECRET = "secret";
    render(<SignupPage />);
    expect(props().googleEnabled).toBe(true);
  });
});
