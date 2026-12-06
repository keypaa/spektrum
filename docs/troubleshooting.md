# Troubleshooting

## AI / chat

**"Add your API key in Settings"** — no server key (`LLM_API_KEY`) and no BYOK
key. Open Settings → Integrations, pick a provider, and paste a key. The key is
write-only; only a masked suffix is stored in the UI.

**"Provider returned error … rate-limited upstream"** — the gateway’s upstream
provider quota is exhausted, common with `:free` models. Retry later, switch to
a paid model, or add your own provider key.

**The PDF is "image-based" / "no extractable text"** — the PDF is a scan with no
text layer. Spektrum does not run OCR. Use the visual preview or provide a
text-based version. See [Documents and PDFs](documents-and-pdf.md).

**A follow-up message disappeared** — fixed: user turns and assistant replies
are no longer merged when they are adjacent text parts. If you still see it,
include the thread id and reload the page.

**Ctrl+K actions are greyed out** — Proofread, Comment, Move to file and Edit
with AI need a non-empty selection in the active file. With a collapsed caret
only the prompt row works (it pins the active file). Escape closes the menu.

**The same tool appears several times** — the model retried the same call (for
example `oldText occurs 0 times`). Identical consecutive tool rows are collapsed;
the underlying retry is still visible once.

## Compilation

**Stuck on "Failed" although the file is fixed** — the UI now judges SSE errors
against the current revision and re-reads `/render/latest`. Hard-refresh; the
server prefers a successful render of the current documents over a newer error
for an older revision.

**Refresh arrow does nothing** — it forces a recompile. If a rate limit or
request error occurs, the message appears in the header next to **Tools**.
Limits are 6/minute (burst 12) and 60/hour; wait for the `Retry-After` window.

**PDF does not update** — the viewer deliberately keeps the last good PDF when
a compile fails. Check the red banner and **View log**. On success the
`result` event swaps the URL.

**No compile at all** — confirm the TeX Live image exists (`./scripts/build-texlive.sh`),
the worker is running, and `TEXLIVE_IMAGE` matches the tag that was built.

## Accounts, signup and Google OAuth

**Signups are closed by default.** A clean environment (no
`ALLOW_PUBLIC_SIGNUP`) rejects new accounts with `invite_required`; existing
invites and the owner bootstrap still work. To open public signup, set
`ALLOW_PUBLIC_SIGNUP=true` for the web app and restart it. That environment
variable is the only switch — the code default stays closed, and public
signups become **members** (no admin promotion).

**No "Continue with Google" button** — it is runtime-gated, not a build flag:
both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` must be set for the web app
before `/login`, `/signup` or `/invite/[token]` renders it. Restart after
changing env.

**Configuring Google OAuth**:

1. In Google Cloud Console, configure the OAuth consent screen (an **External**
   app in Testing is enough to start), then create an **OAuth client ID** of
   type **Web application** under APIs & Services → Credentials.
2. Add the exact authorized redirect URI
   `${BETTER_AUTH_URL}/api/auth/callback/google` (for local dev,
   `http://localhost:3000/api/auth/callback/google`). Better Auth builds it from
   `BETTER_AUTH_URL`, so a host mismatch shows up as
   `redirect_uri_mismatch` at consent time.
3. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` for the web app and
   restart. Keep the secret out of the repo; only the variable names belong in
   `.env.example`.

On `/signup` the Google button requests an explicit sign-up
(`requestSignUp: true`) because the provider has `disableImplicitSignUp`, but
it does **not** bypass the signup gate: a Google-created account still needs
`ALLOW_PUBLIC_SIGNUP=true` or a valid invite, and Google must return a verified
email. Both public signup entry points (`/sign-up/email` and
`/sign-in/social`) share one per-IP budget of 3 requests per 15 minutes, so a
Google sign-up cannot bypass the email throttle.

## Sharing, comments and team chat

**"This link is no longer valid"** — the owner turned link sharing off or minted
a new link, the project was deleted, or the URL is mistyped. Ask the owner for a
fresh link. A link cookie also expires after 7 days; reopening the link renews
it.

**"This invite has expired / already been used / is for a different email"** —
project invitations are single-use, last 7 days, and only redeem against the
address they were sent to. Ask the owner for a new invitation and sign in with
that address.

**I can open a project but cannot edit** — you are a **viewer**. Ask the owner
to change your role to editor in **Share**.

**Team chat is missing** — it appears only when a project has at least two
contributors (owner plus a member), and only for registered owner/members.
Link holders cannot read or post it.

**I cannot post a comment** — posting needs a registered account. Anonymous
share-link guests can read comments but not create them.

**429 on invitations, link redemption or feedback** — the limits are 10
invitations per 15 minutes, 10 link redemptions per 15 minutes per IP, 10 invite
acceptances per 15 minutes per user, and 3 feedback submissions per hour per IP.
Wait for the window to pass.

## Development / CI

**Install fails on Node/pnpm version** — the toolchain is pinned to Node 26.13.0
and pnpm 12.18.0. Use the repo’s `.mise.toml` / `.node-version`.

**E2E icon test fails with a non-16×16 viewBox** — every non-Monaco SVG in the
editor DOM must use `viewBox="0 0 16 16"` with `currentColor`. Scale custom path
data inside that viewBox rather than changing the test.

**`@` picker first item clipped** — the panel must be at least its default
height (260 px). The dropdown is capped at `max-h-40`; resizing the chat smaller
can still clip it, so drag the handle up first.

**Local DB tests fail with ECONNREFUSED** — start the dev infrastructure:
`docker compose -f docker/compose.dev.yml up -d postgres redis seaweedfs`.

For deployment-specific issues (TLS, metrics, backups, rollback), see the
[launch runbook](../zenno/docs/phase-5-launch.md).
