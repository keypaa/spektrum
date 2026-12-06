// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { signUpEmail, signInSocial, push } = vi.hoisted(() => ({
  signUpEmail: vi.fn(),
  signInSocial: vi.fn(),
  push: vi.fn(),
}));

vi.mock("@/auth/client", () => ({
  authClient: {
    signUp: { email: signUpEmail },
    signIn: { social: signInSocial },
  },
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

import SignupForm from "./signup-form";

beforeEach(() => {
  signUpEmail.mockResolvedValue({ error: null });
  signInSocial.mockResolvedValue({ error: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function fillAndSubmit(
  user: ReturnType<typeof userEvent.setup>,
  overrides: { password?: string; confirm?: string } = {},
) {
  const password = overrides.password ?? "correct-horse-battery";
  const confirm = overrides.confirm ?? password;
  await user.type(screen.getByLabelText("Name"), "Ada");
  await user.type(screen.getByLabelText("Email"), "ada@example.com");
  await user.type(screen.getByLabelText("Password"), password);
  await user.type(screen.getByLabelText("Confirm password"), confirm);
  await user.click(screen.getByRole("button", { name: "Create account" }));
}

describe("SignupForm", () => {
  it("signs up with name, email, password and the root callback URL", async () => {
    const user = userEvent.setup();
    render(<SignupForm publicSignupEnabled googleEnabled={false} />);

    await fillAndSubmit(user);

    await waitFor(() =>
      expect(signUpEmail).toHaveBeenCalledWith({
        name: "Ada",
        email: "ada@example.com",
        password: "correct-horse-battery",
        callbackURL: "/",
      }),
    );
    await waitFor(() => expect(push).toHaveBeenCalledWith("/"));
  });

  it("opens for a valid invite and returns to the join page", async () => {
    const user = userEvent.setup();
    render(
      <SignupForm
        publicSignupEnabled={false}
        inviteValid
        inviteToken="tok"
        googleEnabled={false}
      />,
    );

    expect(screen.queryByText("Signups are closed")).toBeNull();
    await fillAndSubmit(user);

    await waitFor(() =>
      expect(signUpEmail).toHaveBeenCalledWith({
        name: "Ada",
        email: "ada@example.com",
        password: "correct-horse-battery",
        callbackURL: "/join/tok",
      }),
    );
    await waitFor(() => expect(push).toHaveBeenCalledWith("/join/tok"));
  });

  it("shows a duplicate-email error returned by the client", async () => {
    signUpEmail.mockResolvedValueOnce({
      error: { status: 409, message: "User already exists with this email" },
    });
    const user = userEvent.setup();
    render(<SignupForm publicSignupEnabled googleEnabled={false} />);

    await fillAndSubmit(user);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("already exists");
    expect(push).not.toHaveBeenCalled();
  });

  it("rejects mismatched passwords before calling the client", async () => {
    const user = userEvent.setup();
    render(<SignupForm publicSignupEnabled googleEnabled={false} />);

    await fillAndSubmit(user, { confirm: "a-completely-different-pass" });

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Passwords do not match",
    );
    expect(signUpEmail).not.toHaveBeenCalled();
  });

  it("rejects passwords shorter than 12 characters", async () => {
    const user = userEvent.setup();
    render(<SignupForm publicSignupEnabled googleEnabled={false} />);

    await fillAndSubmit(user, { password: "too-short" });

    expect((await screen.findByRole("alert")).textContent).toContain("12");
    expect(signUpEmail).not.toHaveBeenCalled();
  });

  it("starts a Google sign-up with requestSignUp and the root callback URL", async () => {
    const user = userEvent.setup();
    render(<SignupForm publicSignupEnabled googleEnabled />);

    await user.click(screen.getByRole("button", { name: "Continue with Google" }));

    expect(signInSocial).toHaveBeenCalledWith({
      provider: "google",
      requestSignUp: true,
      callbackURL: "/",
    });
  });

  it("disables the Google button while a social sign-in is pending", async () => {
    let resolveSignIn!: () => void;
    signInSocial.mockImplementationOnce(
      () =>
        new Promise<{ error: null }>((resolve) => {
          resolveSignIn = () => resolve({ error: null });
        }),
    );
    const user = userEvent.setup();
    render(<SignupForm publicSignupEnabled googleEnabled />);

    const button = screen.getByRole("button", { name: "Continue with Google" });
    await user.click(button);
    await waitFor(() => expect(button).toHaveProperty("disabled", true));
    expect(signInSocial).toHaveBeenCalledTimes(1);

    resolveSignIn();
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
  });

  it("shows an alert and restores the Google button when a social sign-in rejects", async () => {
    signInSocial.mockRejectedValueOnce(new Error("network down"));
    const user = userEvent.setup();
    render(<SignupForm publicSignupEnabled googleEnabled />);

    const button = screen.getByRole("button", { name: "Continue with Google" });
    await user.click(button);

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Something went wrong",
    );
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
  });

  it("shows an alert and restores the submit button when sign-up rejects", async () => {
    signUpEmail.mockRejectedValueOnce(new Error("network down"));
    const user = userEvent.setup();
    render(<SignupForm publicSignupEnabled googleEnabled={false} />);

    await fillAndSubmit(user);

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Something went wrong",
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Create account" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(push).not.toHaveBeenCalled();
  });

  it("does not render the Google button when the provider is disabled", () => {
    render(<SignupForm publicSignupEnabled googleEnabled={false} />);
    expect(
      screen.queryByRole("button", { name: "Continue with Google" }),
    ).toBeNull();
  });

  it("does not render the form when public signup is disabled", () => {
    render(<SignupForm publicSignupEnabled={false} googleEnabled={false} />);
    expect(screen.getByText("Signups are closed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
  });
});
