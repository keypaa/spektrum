# Public Signups + Google OAuth Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let anyone create a Spektrum account with email/password or Google on the free Vercel deployment, while `main`'s closed-signup default and invite flow stay untouched.

**Architecture:** The signup gate already accepts `ALLOW_PUBLIC_SIGNUP=true` as a deployment env var; what is missing is a public sign-up UI and an OAuth entry point that requests sign-up. A server wrapper reads env at runtime and passes feature flags to a client form. Better Auth keeps the gate in `databaseHooks.user.create.before`, so email and Google paths share one authorization rule.

**Tech Stack:** Next.js 16 App Router, Better Auth 1.7.18, Drizzle, React, Vitest, Vercel env vars.

**Spec:** `zenno/specs/2026-11-27-free-serverless-deployment-design.md`; deferred items in `TODO.md`.

---

## Global Constraints

- Work only on branch `free-serverless-deploy`; never change `main` or the VPS deployment path.
- `ALLOW_PUBLIC_SIGNUP` stays `false` in shared code and `.env.example`; it is set to `true` only as a Vercel Production env var after owner bootstrap.
- Public signups are `member` only; there is no admin-promotion path.
- Better Auth signup gate remains the single authorization point for every user-create path.
- OAuth requires a provider-verified email; Google is the only trusted linking provider.
- Google provider uses `disableImplicitSignUp: true`; sign-up requires `requestSignUp: true`.
- Node 26.13.0, pnpm 12.18.0, `engine-strict`; keep `pnpm test`, `pnpm typecheck`, `pnpm lint` green.
- The clickable `Add your API key in Settings` item in `TODO.md` is explicitly out of scope for this plan.

## Owner prerequisite (before Task 2 verification)

Create a Google OAuth client in Google Cloud with authorized redirect URI
`https://spektrum-olive.vercel.app/api/auth/callback/google`, then set Vercel
Production env vars `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` and redeploy.
The login/signup buttons are already gated on both values being present.

## Review Focus

- Closed signup must stay closed when `ALLOW_PUBLIC_SIGNUP=false` — pinned by the existing signup-gate test and the new login-page gating test.
- Public signup must never grant `owner`/`admin` — pinned by the existing `signup-gate.test.ts` admin plugin config assertion.
- Google email must be verified before create/link — pinned by existing `oauth-gate.test.ts` cases.
- Google sign-up must send `requestSignUp: true` — pinned by the new signup-form Google test.
- Free-tier abuse via social sign-up must be rate-limited — pinned by the new auth rate-limit config test.

---

### Task 1: Public email/password sign-up page

**Files:**
- Create: `apps/web/src/app/signup/page.tsx`, `apps/web/src/app/signup/signup-form.tsx`, `apps/web/src/app/signup/signup-form.test.tsx`, `apps/web/src/app/login/login-form.test.tsx`
- Modify: `apps/web/src/app/login/login-form.tsx`, `apps/web/src/app/login/page.tsx`

**Interfaces:**
- Consumes: `authClient.signUp.email({ name, email, password, callbackURL })` from `apps/web/src/auth/client.ts`; `ALLOW_PUBLIC_SIGNUP` from `loadWebEnv()`.
- Produces: `SignupForm({ publicSignupEnabled: boolean; googleEnabled: boolean; githubEnabled?: boolean })`; `LoginForm({ publicSignupEnabled: boolean; googleEnabled: boolean; githubEnabled: boolean })`.

- [ ] **Step 1: Write failing tests for the form and gating**

In `signup-form.test.tsx`: render `<SignupForm publicSignupEnabled googleEnabled={false} />`, fill name `Ada`, email `ada@example.com`, password and confirm `correct-horse-battery`, submit, and assert the mocked `authClient.signUp.email` was called with exactly `{ name: "Ada", email: "ada@example.com", password: "correct-horse-battery", callbackURL: "/" }`. Assert a duplicate-email error from the client is shown in a `role="alert"` node.

In `login-form.test.tsx`: assert no `Create account` link when `publicSignupEnabled={false}`, and a link with `href="/signup"` when true.

- [ ] **Step 2: Run tests to verify RED**

Run: `DATABASE_URL=postgres://spektrum:spektrum@localhost:5432/spektrum_unit REDIS_URL=redis://localhost:6379 S3_ENDPOINT=http://localhost:8333 pnpm exec vitest run apps/web/src/app/signup/signup-form.test.tsx apps/web/src/app/login/login-form.test.tsx`
Expected: FAIL — `SignupForm` module missing and no signup link.

- [ ] **Step 3: Implement the page and forms**

Add `signup/page.tsx` as a `force-dynamic` server wrapper reading `process.env.ALLOW_PUBLIC_SIGNUP === "true"` plus the two Google/GitHub flags, and rendering `SignupForm`. When public signup is disabled, render a "Signups are closed" message instead of the form. Implement `SignupForm` following `invite-form.tsx` styling; validation requires matching passwords and 12+ chars; success calls `router.push(callbackURL)`. Add the `publicSignupEnabled` prop to `LoginForm` and the conditional link. Do not change the shared env default or the signup gate.

- [ ] **Step 4: Run tests to verify GREEN**

Run the Step 2 command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/app/signup apps/web/src/app/login
git commit -m "feat(auth): add public email signup page"
```

### Task 2: Google sign-up button

**Files:**
- Modify: `apps/web/src/app/signup/signup-form.tsx`, `apps/web/src/app/signup/signup-form.test.tsx`

**Interfaces:**
- Consumes: `authClient.signIn.social({ provider: "google", requestSignUp: true, callbackURL })`; existing `validateProviderUserInfo` gate.
- Produces: no new exports; the `googleEnabled` prop controls rendering.

- [ ] **Step 1: Write failing test**

In `signup-form.test.tsx`: render with `googleEnabled`, click `Continue with Google`, and assert the mocked `authClient.signIn.social` was called with exactly `{ provider: "google", requestSignUp: true, callbackURL: "/" }`. Assert the button is absent when `googleEnabled={false}`.

- [ ] **Step 2: Run test to verify RED**

Run: `... pnpm exec vitest run apps/web/src/app/signup/signup-form.test.tsx`
Expected: FAIL — no Google button.

- [ ] **Step 3: Implement**

Add the button to `SignupForm` using the same styling as `invite-form.tsx`; call `authClient.signIn.social` with the exact object above. Leave `login-form.tsx`'s `onSocial` unchanged (sign-in, no `requestSignUp`). Do not touch `oauth-gate.ts` — its existing tests already pin verified-email enforcement and trusted Google linking.

- [ ] **Step 4: Run test and existing gate tests to verify GREEN**

Run: `... pnpm exec vitest run apps/web/src/app/signup/signup-form.test.tsx apps/web/src/auth/oauth-gate.test.ts apps/web/src/auth/signup-gate.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/app/signup
git commit -m "feat(auth): add Google signup to public signup page"
```

### Task 3: Rate-limit social sign-up and document deployment

**Files:**
- Modify: `apps/web/src/auth/auth.ts`, `apps/web/src/auth/login-rate-limit.test.ts`, `docs/serverless-deployment.md`, `docs/README.md`

**Interfaces:**
- Consumes: `BUDGETS.signup` from `packages/shared/src/rate-limit.ts` (`{ limit: 3, windowMs: 900000 }`).
- Produces: Better Auth custom rule for `/sign-in/social` with the same window/max as `/sign-up/email`.

- [ ] **Step 1: Write failing test**

In `login-rate-limit.test.ts`, assert `auth.options.rateLimit?.customRules?.["/sign-in/social"]` equals `{ window: 900, max: 3 }`, and that `/sign-up/email` still equals the same values.

- [ ] **Step 2: Run test to verify RED**

Run: `... pnpm exec vitest run apps/web/src/auth/login-rate-limit.test.ts`
Expected: FAIL — social rule missing.

- [ ] **Step 3: Implement and document**

Add the `/sign-in/social` custom rule to `auth.ts` using `BUDGETS.signup`. In `docs/serverless-deployment.md`, add a section covering Google Cloud OAuth client creation, the exact redirect URI, the two Vercel env vars, the runtime-env-gated buttons, and the fact that a Google sign-up still passes `assertSignupAllowed`. Add the section to `docs/README.md`'s table. Do not commit credentials.

- [ ] **Step 4: Run test and full verification**

Run: `... pnpm exec vitest run apps/web/src/auth/login-rate-limit.test.ts`, then full `pnpm test && pnpm typecheck && pnpm lint`.
Expected: all green.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/auth docs
git commit -m "feat(auth): rate-limit social signup and document Google OAuth"
```
