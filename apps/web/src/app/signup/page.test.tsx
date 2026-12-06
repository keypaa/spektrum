// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

type SignupFormProps = {
  publicSignupEnabled: boolean;
  inviteValid?: boolean;
  inviteToken?: string;
  googleEnabled: boolean;
  githubEnabled: boolean;
};

const { SignupForm, inviteStatus } = vi.hoisted(() => ({
  SignupForm: vi.fn((_props: SignupFormProps) => null),
  inviteStatus: vi.fn(async (_token: string): Promise<unknown> => ({
    ok: false,
    reason: "invalid",
  })),
}));

vi.mock("./signup-form", () => ({ default: SignupForm }));
vi.mock("@/lib/share-tokens", () => ({ getProjectInviteStatus: inviteStatus }));

import SignupPage from "./page";

const originalEnv = { ...process.env };

afterEach(() => {
  cleanup();
  SignupForm.mockClear();
  inviteStatus.mockReset();
  inviteStatus.mockResolvedValue({ ok: false, reason: "invalid" });
  process.env = { ...originalEnv };
});

async function renderPage(searchParams: Record<string, string> = {}): Promise<void> {
  render(await SignupPage({ searchParams: Promise.resolve(searchParams) }));
}

function props(): SignupFormProps {
  return SignupForm.mock.calls.at(-1)![0];
}

describe("SignupPage env wiring", () => {
  it("is closed and hides every provider with a clean environment", async () => {
    delete process.env.ALLOW_PUBLIC_SIGNUP;
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.GITHUB_CLIENT_ID;
    delete process.env.GITHUB_CLIENT_SECRET;
    await renderPage();
    expect(props()).toEqual({
      publicSignupEnabled: false,
      inviteValid: false,
      inviteToken: undefined,
      googleEnabled: false,
      githubEnabled: false,
    });
    expect(inviteStatus).not.toHaveBeenCalled();
  });

  it("opens only when ALLOW_PUBLIC_SIGNUP is exactly \"true\"", async () => {
    process.env.ALLOW_PUBLIC_SIGNUP = "true";
    await renderPage();
    expect(props().publicSignupEnabled).toBe(true);

    SignupForm.mockClear();
    process.env.ALLOW_PUBLIC_SIGNUP = "false";
    await renderPage();
    expect(props().publicSignupEnabled).toBe(false);
  });

  it("enables Google only when both credentials are present", async () => {
    process.env.GOOGLE_CLIENT_ID = "id";
    await renderPage();
    expect(props().googleEnabled).toBe(false);

    SignupForm.mockClear();
    process.env.GOOGLE_CLIENT_SECRET = "secret";
    await renderPage();
    expect(props().googleEnabled).toBe(true);
  });
});

describe("SignupPage invite context", () => {
  it("stays closed without an invite while public signup is off", async () => {
    delete process.env.ALLOW_PUBLIC_SIGNUP;
    await renderPage();
    expect(props().inviteValid).toBe(false);
    expect(inviteStatus).not.toHaveBeenCalled();
  });

  it("opens for a valid pending invite without opening public signup", async () => {
    delete process.env.ALLOW_PUBLIC_SIGNUP;
    inviteStatus.mockResolvedValueOnce({
      ok: true,
      projectId: "p1",
      email: "invitee@example.com",
      role: "editor",
    });
    await renderPage({ invite: "tok" });
    expect(inviteStatus).toHaveBeenCalledWith("tok");
    expect(props()).toMatchObject({
      publicSignupEnabled: false,
      inviteValid: true,
      inviteToken: "tok",
    });
  });

  it("recognizes an invite carried in from=/join/<token>", async () => {
    inviteStatus.mockResolvedValueOnce({
      ok: true,
      projectId: "p1",
      email: "invitee@example.com",
      role: "editor",
    });
    await renderPage({ from: "/join/tok?p=main.tex" });
    expect(inviteStatus).toHaveBeenCalledWith("tok");
    expect(props().inviteValid).toBe(true);
  });

  it("stays closed for an expired, used, revoked or invalid invite", async () => {
    delete process.env.ALLOW_PUBLIC_SIGNUP;
    for (const reason of ["expired", "used", "revoked", "invalid"]) {
      SignupForm.mockClear();
      inviteStatus.mockResolvedValueOnce({ ok: false, reason });
      await renderPage({ invite: "tok" });
      expect(props().inviteValid).toBe(false);
      expect(props().inviteToken).toBeUndefined();
    }
  });
});
