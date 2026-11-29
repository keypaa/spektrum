# Serverless deployment (Vercel Hobby)

This is the runbook for the **free public deployment** on this branch. The
Docker Compose/Caddy stack on `main` is a separate, untouched deployment path;
its runbook is [`zenno/docs/phase-5-launch.md`](../zenno/docs/phase-5-launch.md).
Nothing here changes the VPS path or shared defaults.

Target URL: **`https://spektrum.vercel.app`**. Vercel subdomains are globally
unique — if it is taken, use `spektrum-<short-suffix>.vercel.app` so `spektrum`
stays in the hostname. Substitute that URL everywhere below.

The build configuration has its own note:
[`serverless-build-notes.md`](serverless-build-notes.md) explains why this
branch builds with webpack and stubs BLAKE3 instead of using Turbopack.

## 1. What this deployment is (and is not)

- Vercel Hobby, Next.js 16 App Router, Node runtime, pnpm 12.18.0 / Node
  26.13.0 (pinned and enforced).
- Neon Postgres, Upstash Redis over **REST only**, and two S3-compatible
  **Backblaze B2** buckets. No credit card is required for any of them.
- Compilation runs in the **browser** via `@siglum/engine@0.2.2` (MIT), loading
  TeX Live 2026 assets from `https://packages.siglum.org`. No AGPL code is
  vendored or modified; the evidence is in
  [`zenno/docs/2026-11-27-wasm-feasibility.md`](../zenno/docs/2026-11-27-wasm-feasibility.md).
- Large files (imports, pasted images, PDF/SyncTeX results) go straight to B2
  through short-lived signed URLs; the app stores only `u/<userId>/<kind>/…`
  keys. See [`compilation.md`](compilation.md) and
  [`image-chat-input.md`](image-chat-input.md).
- Link-based sharing, realtime co-editing (Yjs over WebSockets) and the feedback
  form ship with this deployment. They add **no new environment variables**:
  the signed link cookie reuses `BETTER_AUTH_SECRET`, the room reuses Neon and
  Upstash REST, and feedback is written to Neon. See §11.
- **No** Docker socket, permanent worker, local persistent filesystem, or host
  cron. Hobby is **non-commercial/fair-use**, with 4.5 MB request bodies, 2 GB
  fixed memory (not configurable) and 300 s maximum function duration.
- If `spektrum.vercel.app` is already taken, Vercel assigns a suffixed URL such
  as `spektrum-olive.vercel.app`. Use that exact URL in `BETTER_AUTH_URL`,
  `PUBLIC_URL` and the bucket CORS origins — the app's CSRF guard compares
  against `BETTER_AUTH_URL`, so a placeholder URL breaks sign-in.

## 2. Provision the services

### Neon (Postgres)

1. Create a free Neon project; note the region (keep everything near Vercel).
2. In the SQL editor run `CREATE EXTENSION IF NOT EXISTS citext;` — the schema
   depends on it.
3. Copy the **pooled** connection string with `sslmode=require` for
   `DATABASE_URL`. Migrations use the same value (§4).

### Upstash (Redis)

1. Create a free Redis database in the same region.
2. Copy the REST URL and token into `UPSTASH_REDIS_REST_URL` and
   `UPSTASH_REDIS_REST_TOKEN`.
3. **Leave `REDIS_URL` empty or unset.** `REDIS_URL` wins whenever it has a
   value, and `ioredis` sockets cannot run in Vercel functions. `.env.example`
   ships `REDIS_URL=` (blank) with a VPS/dev comment; keep it blank on Vercel.
   Never copy a `redis://…` value into a Vercel environment variable.

### Backblaze B2 (S3-compatible)

Cloudflare R2 also works but requires a payment method to activate even on its
free tier. B2's first 10 GB is free with no card.

1. Create two **private** buckets: `spektrum-uploads` and `spektrum-pdf` (names
   must be globally unique). Copy the **Endpoint** from each bucket card, for
   example `s3.us-east-005.backblazeb2.com`.
2. Create an **Application Key** with **Read & Write** access to both buckets.
   Set `S3_ENDPOINT=https://<endpoint>`, `S3_REGION=auto`,
   `S3_BUCKET=spektrum-uploads`, `S3_PDF_BUCKET=spektrum-pdf`, and the keyID /
   applicationKey as `S3_ACCESS_KEY` / `S3_SECRET_KEY`. B2's master key does not
   work with the S3 API.
3. Add a **CORS rule on both buckets** allowing **PUT and GET** from the app
   origin (`https://spektrum.vercel.app`, plus a Preview origin if you use one).
   PUT is needed for signed browser uploads; GET is needed for the browser-side
   SyncTeX read (the client follows a signed URL minted by
   `/api/projects/:projectId/render/:revision/synctex/url`). The PDF itself is
   streamed server-side by `/api/projects/:projectId/render/:revision/pdf` via
   `getObject`/`getObjectRange`, so a signed PDF GET is **not** required —
   allowing GET on the PDF bucket is harmless. B2 uses its own CORS format:
```json
[
  {
    "AllowedOrigins": ["*"],
    "AllowedMethods": ["GET", "PUT", "HEAD", "POST", "DELETE"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```
   A PUT-only policy breaks SyncTeX downloads and a GET-only policy breaks every
   upload. B2's dashboard expects its own `corsRuleName` + `s3_*` variant; if a
   dashboard-entered rule leaves `GetBucketCors` returning
   `NoSuchCorsConfiguration`, apply the S3-format rule above with
   `PutBucketCors` instead. Verify with `GetBucketCors`. B2 buckets are versioned by default; add a lifecycle rule to keep
   only the latest version if storage grows.

## 3. Environment variables (Vercel project → Production and Preview)

| Variable | Value / source |
|---|---|
| `DATABASE_URL` | Neon pooled URL, `sslmode=require` |
| `UPSTASH_REDIS_REST_URL` | Upstash REST URL |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash REST token |
| `REDIS_URL` | **empty or unset** (see §2) |
| `BETTER_AUTH_SECRET` | generated, ≥32 chars (`openssl rand -base64 32`) |
| `BETTER_AUTH_URL` | `https://spektrum.vercel.app` |
| `LLM_KEY_ENCRYPTION_SECRET` | generated, ≥32 chars; changing it loses BYOK keys |
| `PUBLIC_URL` | `https://spektrum.vercel.app` (documentation/meta only; the CSRF guard uses `BETTER_AUTH_URL`) |
| `S3_ENDPOINT` | `https://<b2-endpoint>` (e.g. `https://s3.us-east-005.backblazeb2.com`; also added to CSP `connect-src`) |
| `S3_BUCKET` | `spektrum-uploads` |
| `S3_PDF_BUCKET` | `spektrum-pdf` |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | B2 application keyID / applicationKey |
| `S3_REGION` | `auto` |
| `ENGINE_ASSET_ORIGIN` | `https://packages.siglum.org` (allowlisted CDN in CSP) |
| `ENGINE_PACKAGE_ORIGIN` | `https://packages.siglum.org/api/texlive` (allowlisted package server) |
| `ALLOW_PUBLIC_SIGNUP` | `false` for the first deploy; `true` only after §6 |
| `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL_CHAT`, `LLM_MODEL_FAST` | optional server key/defaults; member traffic is BYOK |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | optional; buttons appear only when configured (Google: §7) |
| `METRICS_TOKEN` | optional; `/api/metrics` returns 503 without it |
| `SENTRY_DSN` | optional; leave unset unless CSP for the ingest host is added |

`ACME_EMAIL`, `POSTGRES_USER/PASSWORD/DB`, `DOCKER_GID`, `IMAGE_TAG`,
`TEXLIVE_IMAGE`, `HEALTH_PORT`, `BACKUP_DEST_ROOT` and `SENTRY_INGEST_HOST`
are VPS-only or unused here.

**No variables were added for collaboration, sharing or feedback.** The
`spektrum_link_access` cookie is HMAC-signed with the existing
`BETTER_AUTH_SECRET` (rotating it invalidates outstanding link cookies), the
WebSocket room reads/writes the same Neon `DATABASE_URL` and Upstash REST
variables, and `/api/feedback` writes to Neon. Keep `BETTER_AUTH_URL` and
`PUBLIC_URL` at the exact deployed origin so the browser sends the cookie on
same-origin `wss://` upgrades.

The CSP is built by `apps/web/src/lib/serverless-config.ts`: with no engine or
storage origins set it is `'self'`-only; the engine variables add only the pinned CDN
origin and `S3_ENDPOINT` adds its HTTPS origin to `connect-src`. `script-src`
always includes `blob:` and `worker-src 'self' blob:` stays, as required by the
Siglum worker. `connect-src 'self'` already covers a same-origin WebSocket
upgrade (`wss://<the-app-host>/api/realtime/...`); the realtime client derives
`ws:`/`wss:` from `window.location.protocol`, so **no extra `wss:` CSP source is
needed** on Vercel. `vercel.json` also exposes an optional same-origin rewrite
`/engine/:path*` → `https://packages.siglum.org/:path*`; the pinned SDK currently
uses the CDN directly, so the env values above are what make it work today.

## 4. Build and release

`vercel.json` runs `pnpm install --frozen-lockfile` and
`pnpm --filter @spektrum/web build` from the repository root. Vercel sets
`VERCEL=1`, which makes `next.config.ts` skip `output: "standalone"` and makes
the PDF-worker copy script warn and skip the standalone-only server target when
that directory is absent (VPS/dev builds still fail loudly if it is missing).
`maxDuration = 300`
is exported from the chat and render-commit routes.

There is no shell on Vercel, so run schema/owner setup locally against Neon:

```bash
export DATABASE_URL='postgres://…pooled…sslmode=require'
pnpm db:migrate
read -rsp 'owner password: ' OWNER_PASSWORD && export OWNER_PASSWORD
pnpm --filter @spektrum/web admin:create-owner \
  --email you@example.com --name "Your Name"
```

`admin:create-owner` refuses to run twice while an owner exists. If an
`apps/web/.env.local` is present, pass `DATABASE_URL` explicitly as above so
that the stale local value cannot win.

The collaboration/sharing migration **must** be included in that `pnpm db:migrate`
run. `0005_strange_giant_man.sql` adds the `general_access`,
`share_token_hash` and `share_token_encrypted` columns on `projects`, the
`project_invites`, `yjs_snapshots`, `yjs_updates` and `feedback` tables, and the
`general_access` / `invite_role` / `feedback_rating` enums. It was applied to the
local test database during development, **not** to Neon — without it, sharing,
rooms and feedback fail at runtime (there is no auto-migration on Vercel).

Release order for a fresh project:

1. Import the repo, branch `free-serverless-deploy`, root directory = repo root.
2. Provision §2, fill §3 for Production **and** Preview with
   `ALLOW_PUBLIC_SIGNUP=false`.
3. Run the §4 migration and owner bootstrap against Neon.
4. Build a **Preview** deployment first and confirm `@node-rs/argon2` (native
   module) loads — sign in there before going live. A local hash/verify test
   exists but does not prove the Vercel Amazon Linux build.
5. Deploy Production, run the §5 smoke checklist, then do the §6 signup flip.
6. Rollback = redeploy the previous Vercel deployment. Migrations are additive;
   provider data is not rolled back with code.

## 5. Smoke checklist (fresh project)

All steps are executable from a browser plus the local CLI above; no Vercel
shell is needed.

- [ ] `GET https://spektrum.vercel.app/api/health` → `{"ok":true,...}`. If
      `redis` is `down`, `REDIS_URL` is set or the Upstash values are wrong.
- [ ] Response headers include the full CSP: `default-src 'self'`,
      `script-src … blob:`, `worker-src 'self' blob:`, and `connect-src 'self'
      https://packages.siglum.org https://<endpoint>.backblazeb2.com`.
- [ ] Sign in as the bootstrapped owner (this is the Preview argon2 check).
- [ ] Signup is **closed** before the flip: a fresh browser cannot register.
- [ ] Create a project, create/edit/save a file, reload — content persists.
- [ ] Compile: first load downloads ~30 MB of engine assets; PDF preview, log
      and diagnostics appear; **Reload** shows the persisted render for the
      current revision (the app streams it from B2, no signed PDF GET).
- [ ] Cursor-to-PDF SyncTeX jump works (browser follows a signed SyncTeX GET;
      requires CORS GET on the PDF bucket).
- [ ] Chat text with a BYOK key streams SSE and edits propose diffs; a
      member without a key is told to add one in Settings.
- [ ] Paste an image into chat, send it, reload the thread and see the
      thumbnail (signed PUT to `u/<userId>/chat-image/…` + owner-only read).
- [ ] `Retry without images` after a gateway image rejection; later turns stay
      text-only.
- [ ] `/api/admin/*` is 404 for a member and reachable for the owner.
- [ ] After the flip, a fresh signup registers as a **member** and still cannot
      reach admin routes.
- [ ] With Google credentials configured, *Continue with Google* appears on
      both `/login` and `/signup`; a Google sign-up registers as a member
      only, and a fourth attempt from the same IP within 15 minutes is 429.
- [ ] Open the same document in two browsers: both show presence avatars /
      cursors and an edit in one appears in the other within a second (§11).
- [ ] From the Share dialog, **Copy link** and open it in a signed-out browser:
      it validates at `/share/<token>`, sets a `spektrum_link_access` cookie and
      grants editor access without creating a `project_members` row.
- [ ] Change a member to viewer: their live socket turns read-only on the next
      15 s heartbeat, and a viewer cannot send a document update (closed 4403).
- [ ] Rotate/revoke the share link: an already-open link-cookie socket is
      closed on the next heartbeat and the old URL no longer grants access.
- [ ] Submit feedback (*helpful* / *needs_work*) from the account menu; the
      fourth submission from the same IP within an hour returns 429.
- [ ] The browser console shows **no CSP violation** on WebSocket connect —
      same-origin `wss://` is covered by `connect-src 'self'`.

## 6. Public signup and BYOK onboarding

`ALLOW_PUBLIC_SIGNUP` stays `false` in shared code (that protects `main`). Only
**after** the owner exists, set `ALLOW_PUBLIC_SIGNUP=true` as a Vercel
environment variable for Production and redeploy. Verify a fresh signup can
register but cannot reach admin routes. Public signups are members; **there is
no admin-promotion path** on this branch — promote nobody by accident, and plan
to use the bootstrapped owner for administration.

Members use their own key: **Settings → Integrations → LLM API key**. It is
encrypted with `LLM_KEY_ENCRYPTION_SECRET` and never returned in plaintext. The
optional server key is owner-only and owner traffic can incur real spend.

## 7. Google sign-in (OAuth)

Google is optional: without credentials there is no Google button anywhere, and
email/password and invites keep working. To enable it:

1. In Google Cloud Console, configure the OAuth consent screen (an **External**
   app in Testing is enough to start) and create an **OAuth client ID** of type
   **Web application** under APIs & Services → Credentials.
2. Add the exact authorized redirect URI
   `https://spektrum.vercel.app/api/auth/callback/google`. Better Auth builds
   this from `BETTER_AUTH_URL`, so the path must match your deployed host: if
   you got a suffixed URL such as `spektrum-olive.vercel.app`, use
   `https://spektrum-olive.vercel.app/api/auth/callback/google` instead. A
   mismatch produces `redirect_uri_mismatch` at consent time.
3. Set the two Vercel environment variables — `GOOGLE_CLIENT_ID` (the client
   ID) and `GOOGLE_CLIENT_SECRET` (the client secret) — for Production and, if
   you use Preview deployments, Preview too. Redeploy after changing them.
   Keep the secret out of the repo; only the variable **names** belong in
   `.env.example` and this document.

The buttons are **runtime-env-gated**, not build-time flags: the server
components for `/login`, `/signup` and `/invite/[token]` are dynamic and
render the *Continue with Google* button only when **both** variables are
present, passing `googleEnabled` to the client form. With either value
missing the button is absent and no credentials are sent to the browser.

On `/signup`, the button calls
`authClient.signIn.social({ provider: "google", requestSignUp: true, callbackURL: "/" })`.
Google's provider has `disableImplicitSignUp: true`, so an explicit
`requestSignUp` is required — but it does **not** bypass the signup gate:
`databaseHooks.user.create.before` still calls `assertSignupAllowed` for
Google-created users. While `ALLOW_PUBLIC_SIGNUP=false`, a Google sign-up for
an address with no valid invite is rejected with `invite_required`; after the
§6 flip it succeeds as a **member** only, with no admin-promotion path. The
provider must also return a verified email. Both public signup entry points,
`/sign-up/email` and `/sign-in/social`, share the 3 / 15 min per-IP budget
(§8). Better Auth keys rate-limit rules by **path**, not by intent: the
`/sign-in/social` rule therefore throttles every Google sign-in through that
endpoint, not only public sign-ups. Returning users clicking *Continue with
Google* on `/login` and invited users redeeming an invite with Google on
`/invite/[token]` spend from the same 3 / 15 min per-IP budget.

## 8. Quotas and abuse control

Public signup is throttled per IP (3 / 15 min) and **email** sign-in is
5 / 15 min. The 3 / 15 min budget is keyed to the whole `/sign-in/social`
path, so it applies to **all** social sign-ins — public sign-up on `/signup`,
returning-user sign-in on `/login`, and invite redemption on
`/invite/[token]` — even though only the first creates a public account. It
is shared with `/sign-up/email` (§7). Per user: compile 6/min (burst 12) and
60/hour, AI 30/min, uploads 20/min,
imports 10/min. Storage is capped at **256 MiB declared per UTC day**; exceeding
it locks the user out until midnight. Per-object ceilings are 26 MiB (import),
30 MiB (workspace), 1 MiB (chat image) and 20 MiB (render). Every signed key is
checked for the `u/<userId>/<kind>/` prefix and kind before persistence, and
each consumer re-reads the object with `getObject` and rejects it if the **actual**
size exceeds the cap — a presigned PUT cannot enforce content length.

## 9. Backups

There is no `backup.sh` or host cron here. Use provider features: Neon
snapshots/PITR (and branches before risky migrations), Upstash's export/backup
option for rate-limit/auth state, and B2 versioning or a periodic
`rclone`/`b2` copy of both buckets to storage you control. Verify a
restore to a scratch Neon project before relying on it. Keep secrets out of the
repo; only `.env.example` and this document are committed.

## 10. Known limits

- Hobby is non-commercial, fair-use; abuse can pause the project. Request bodies
  are capped at **4.5 MB** (the route's 8 MiB chat guard is unreachable on
  Vercel), memory is a fixed 2 GB, and functions (including SSE streams) are
  cut at **300 s**.
- Upstash REST has no long-lived TCP `SUBSCRIBE`; the realtime bus uses its REST
  **SSE** endpoint (`POST <rest-url>/subscribe/<channel>` with
  `Accept: text/event-stream`) for cross-instance fan-out, and aborts the stream
  on unsubscribe. This is covered by a mocked SSE stream in tests, but the **live
  Upstash SSE spike was not run** (no REST credentials in this environment), so
  per-instance connection limits remain documentation, not evidence. Chat SSE is
  streamed directly from the gateway and is unaffected; the old server-side
  render SSE path does not exist on this branch.
- Node cold starts and Neon's scale-to-zero add latency after inactivity; B2
  and Upstash free quotas are finite.
- Browser WASM is not full TeX Live: first load is large (~30 MB wasm plus
  bundles), package coverage depends on `packages.siglum.org`, and BibTeX/biber
  or exotic packages may fail. If the CDN is unavailable, the PDF viewer still
  displays previously uploaded PDFs.
- Import processing has no cross-instance module lock; compile needs none
  because it runs in the browser.
- `@node-rs/argon2` must be validated on a Vercel Preview build before launch.
- The 3 / 15 min `/sign-in/social` budget is path-wide: a fourth Google
  sign-in from the same IP within 15 minutes can be 429 whether it starts on
  `/signup`, `/login` or `/invite/[token]`. `/signup` shows an inline
  alert for the failure, but the existing `/login` and `/invite/[token]`
  forms have no 429 error UI, so those attempts can fail with no inline
  feedback.
- No admin promotion for public signups; no Docker, no worker, no local
  persistent filesystem, no host cron.
- Realtime rooms have **no persistent server process**: every socket loads its
  `Y.Doc` from Neon and cross-instance fan-out goes through Upstash REST SSE.
  The `upgradeWebSocket` handler needs the Vercel runtime context, so the
  lifecycle tests use a fake socket and a mocked `@vercel/functions`; a live
  two-browser upgrade has not been smoke-tested here (§11).
- A link-only visitor (no `project_members` row) can edit the shared document,
  compile, view PDFs/logs and **download renders**; only export and project
  settings require membership. A role downgrade is detected on the next 15 s
  heartbeat: the socket closes with `4404` and the client refreshes the RSC
  before re-enabling edits; a full revocation closes with `4403`.

## 11. Collaboration, sharing and feedback on serverless

The 2026-11-28 collaboration/sharing design promoted realtime co-editing and
sharing from deferred to shipped. All of it reuses existing infrastructure —
**no new environment variables** (§3).

### Link-cookie access

- `/share/[token]` validates the signed token server-side (10 redemptions /
  15 min per IP), then sets **`spektrum_link_access`**: HMAC-signed with
  `BETTER_AUTH_SECRET`, `HttpOnly`, `SameSite=Lax`, `Secure` in production,
  `Path=/`, 7-day `Max-Age`. It creates **no** `project_members` row.
- The cookie is verified per request by the web access layer and used as a cheap
  presence check by the proxy. Rotating `shareTokenHash` (link rotate/revoke) or
  `BETTER_AUTH_SECRET` invalidates outstanding cookies.
- `general_access` on `projects` is `invited` (default) or `link`. In `link`
  mode a holder of the cookie is a document **editor**; viewers are set by
  email invite (`project_invites`, `invite_role` = `editor` | `viewer`).
- `proxy.ts` lists `/share`, `/join`, `/api/realtime` and `/api/feedback` as
  public paths (excluded from its matcher), so the cookie is set and the upgrade
  reaches the route handler. For `/u/...` and `/api/projects/...`, the presence
  of the link cookie passes the proxy's cheap pre-filter; signature, expiry,
  role and ban state are re-checked by `resolvePrincipal` per request.

### WebSocket room endpoint

- URL: same-origin `/api/realtime/<projectId>?room=<projectId>:<documentId>`;
  the client uses `wss:` on HTTPS and `ws:` on HTTP. It is covered by
  `connect-src 'self'` — **no extra CSP source is needed**.
- The GET route uses `@vercel/functions`' `upgradeWebSocket` (Node runtime,
  `force-dynamic`) and speaks a y-websocket-compatible protocol hand-rolled
  against `y-protocols` (sync 0, awareness 1, awareness-query 3).
- The room must be an eligible inline text document (`blobKey === null` and a
  text kind); blob-backed and binary `?room` values are rejected before upgrade.
- Access is checked at connect (viewer minimum) and the role granted there is
  re-checked on the **same 15 s heartbeat** that re-parses the stored raw cookie
  header. Editor→viewer downgrade closes `4404` (the client refreshes its RSC
  before typing again); full revocation and a viewer's update frame close
  `4403`. Socket upgrades are capped at 30/min per trusted rightmost forwarded
  hop, and guest update frames at 60/min per guest identity.
- There is no room process: each socket owns a `Y.Doc` loaded from Neon, a bus
  subscriber, and awareness state. Updates are appended to `yjs_updates`
  **before** bus publish, so a publish failure never loses a row. A reconnect
  step-2 from an editor carrying peer-unknown state takes the same durable path
  as an update frame; viewer step-2 stays in memory only.

### Room lifecycle and the projection barrier

- Updates compact into `yjs_snapshots` at 200 pending rows, after a max 15 s
  batch age, and on socket close.
- `POST /api/projects/<projectId>/projections/flush` is an idempotent internal
  barrier that compacts the room and projects merged text into
  `documents.content`. The client calls it before compile/export/render commit;
  export/all-export and duplicate use principal-aware variants so link-only
  visitors get 404.
- `/api/projects/<projectId>/render-artifacts/sign` is the project-scoped render
  signing route used for link-guest uploads; viewers may sign a render because
  keys are owner-scoped and signing does not mutate a document. Render commits
  likewise require viewer, not editor, access.

### Reconnect and 300 s ceiling

- Vercel Hobby cuts functions at **300 s**; the room handler closes the socket
  at that ceiling (`HOBBY_MAX_DURATION_MS = 300_000`) so the client can reconnect
  and resync from Postgres. Status moves `connected → reconnecting → connected`
  after the new sync completes; it stays `reconnecting` until then.

### Quotas added by this feature

| Budget | Limit |
|---|---|
| Link redemption / invite acceptance | 10 / 15 min per IP |
| Invite creation | 10 / 15 min |
| WebSocket connect | 30 / min per IP — **budget defined but not wired at the upgrade** (see §12) |
| Feedback submit | 3 / hour per trusted IP (rightmost `x-forwarded-for` hop) |

`POST /api/feedback` is public (anonymous allowed), accepts `helpful` /
`needs_work` and an optional comment, and attributes the row to a session only
when one is present.

## 12. Deferred cleanups (non-blocking)

The implementation ledger
(`.superpowers/sdd/2026-11-28-collaboration-sharing/progress.md`) rolls up
review minors that were deliberately left for a later cleanup. None block this
deployment:

- Access/sharing: share-invite budget value is doc-sourced; guest display
  identity changes when a link cookie is reissued; banned anonymous visitors
  cannot be revoked by userId; `errorResponse` maps `ForbiddenError("project")`
  to 404 globally; guest PATCH on non-Yjs projects is intentionally allowed.
- Rooms/realtime: the defined `wsConnect` budget (30/min) is **not** applied at
  the upgrade; bus callback error isolation, duplicate local fan-out,
  awareness-query replies, non-binary frames and the `@vercel/functions`
  `maxPayload` option remain unverified; step2 is applied in memory without
  persistence; SSE payloads avoid raw newlines via base64(JSON(...)).
- Editor/client: cleanup destroys provider/binding but not the `Y.Doc`;
  awareness fallback can be stale; compilation stays gated on the
  `realtimeCompilation` preference; AI hunks on an unopened collab file are
  rejected with an "open the file first" error.
- Export/barrier: `flushProject` is O(N) and non-transactional; export-all can
  call `listAccessibleProjects` twice under concurrent membership change;
  render signing charges client-declared size (B2 maxBytes not re-verified).
- Feedback: the IP fallback to `x-real-ip` could be spoofed outside Vercel;
  the UI stays interactive while a submission is in flight; no comment length
  cap.
