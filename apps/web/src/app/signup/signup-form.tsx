"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { authClient } from "@/auth/client";

type SignupFormProps = {
  publicSignupEnabled: boolean;
  /** A valid pending project invite opens the form while public signup is off. */
  inviteValid?: boolean;
  /** When set, signup lands back on /join/<token> to redeem the invite. */
  inviteToken?: string | undefined;
  googleEnabled: boolean;
  // Reserved for the GitHub provider (spec §10.4); no button is rendered yet.
  githubEnabled?: boolean;
};

export default function SignupForm(props: SignupFormProps) {
  const router = useRouter();
  const signupEnabled = props.publicSignupEnabled || props.inviteValid === true;
  const callbackURL = props.inviteToken
    ? `/join/${encodeURIComponent(props.inviteToken)}`
    : "/";
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Defence in depth: the server wrapper hides the form when closed, but the
  // form must never accept a sign-up if it is rendered without an invite.
  if (!signupEnabled) {
    return (
      <Card>
        <h1
          className="text-center text-2xl font-semibold"
          style={{ color: "var(--fg-primary)" }}
        >
          Create account
        </h1>
        <p className="mt-4 text-center text-sm" style={{ color: "var(--fg-secondary)" }}>
          Signups are closed
        </p>
      </Card>
    );
  }

  async function onGoogle() {
    setError(null);
    setLoading(true);
    // Google has disableImplicitSignUp: true, so this sign-up needs an
    // explicit requestSignUp; the OAuth gate still rejects unverified emails.
    try {
      await authClient.signIn.social({
        provider: "google",
        requestSignUp: true,
        callbackURL,
      });
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password !== confirm) {
      setError("Passwords do not match");
      return;
    }
    if (password.length < 12) {
      setError("Password must be at least 12 characters.");
      return;
    }
    setLoading(true);
    try {
      const { error: err } = await authClient.signUp.email({
        name,
        email,
        password,
        callbackURL,
      });
      if (err) {
        setError(err.message ?? "Could not create your account.");
        return;
      }
      router.push(callbackURL);
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card>
      <h1
        className="text-center text-2xl font-semibold"
        style={{ color: "var(--fg-primary)" }}
      >
        Create account
      </h1>
      {props.googleEnabled && (
        <button
          type="button"
          onClick={onGoogle}
          disabled={loading}
          className="mt-6 w-full rounded-full py-2.5 text-sm font-medium disabled:opacity-60"
          style={{
            background: "var(--button-primary-bg)",
            color: "var(--button-primary-text)",
          }}
        >
          Continue with Google
        </button>
      )}
      <form onSubmit={onSubmit} className="mt-6 flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="name" className="text-sm" style={{ color: "var(--fg-secondary)" }}>
            Name
          </label>
          <input
            id="name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-lg border px-3 py-2 text-sm outline-none"
            style={{
              background: "var(--input-bg)",
              borderColor: "var(--input-border)",
              color: "var(--fg-primary)",
            }}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="email" className="text-sm" style={{ color: "var(--fg-secondary)" }}>
            Email
          </label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-lg border px-3 py-2 text-sm outline-none"
            style={{
              background: "var(--input-bg)",
              borderColor: "var(--input-border)",
              color: "var(--fg-primary)",
            }}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="password" className="text-sm" style={{ color: "var(--fg-secondary)" }}>
            Password
          </label>
          <input
            id="password"
            type="password"
            autoComplete="new-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-lg border px-3 py-2 text-sm outline-none"
            style={{
              background: "var(--input-bg)",
              borderColor: "var(--input-border)",
              color: "var(--fg-primary)",
            }}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="confirm" className="text-sm" style={{ color: "var(--fg-secondary)" }}>
            Confirm password
          </label>
          <input
            id="confirm"
            type="password"
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className="w-full rounded-lg border px-3 py-2 text-sm outline-none"
            style={{
              background: "var(--input-bg)",
              borderColor: "var(--input-border)",
              color: "var(--fg-primary)",
            }}
          />
        </div>
        {error && (
          <p role="alert" className="text-sm" style={{ color: "var(--red-500)" }}>
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={loading}
          className="mt-2 w-full rounded-full py-2.5 text-sm font-medium disabled:opacity-60"
          style={{
            background: "var(--button-primary-bg)",
            color: "var(--button-primary-text)",
          }}
        >
          Create account
        </button>
      </form>
      <p className="mt-6 text-center text-sm" style={{ color: "var(--fg-secondary)" }}>
        Already have an account?{" "}
        <Link href="/login" className="underline">
          Sign in
        </Link>
      </p>
    </Card>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <main
      className="flex min-h-screen items-center justify-center"
      style={{ background: "var(--bg-app)" }}
    >
      <div
        className="w-full max-w-[585px] p-8"
        style={{
          background: "var(--modal-bg)",
          borderRadius: "var(--radius-2xl)",
          boxShadow: "var(--shadow-surface)",
        }}
      >
        {children}
      </div>
    </main>
  );
}
