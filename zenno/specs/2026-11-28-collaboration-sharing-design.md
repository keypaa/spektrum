# Collaboration, sharing and feedback — design

Date: 2026-11-28
Status: approved for planning (approach A and both owner questions answered; reviewer GREEN 2026-11-28)
Branch: `free-serverless-deploy` only. `main` stays untouched.
Supersedes the v1 deferrals in `2026-11-07-spektrum-design.md` §1.2, §9.5, §10.1b, §14.

## Intent and why

Prism shuts down on 1 January 2027. Spektrum must be a drop-in replacement, and
the parts of Prism that people actually collaborate with are still missing: the
person+ button beside the project chooser, a working Share dialog, live
cursors/concurrent editing, and a Give feedback action that opens something.
The binding spec explicitly deferred these to v2 but left the hooks
(`project_members` in the schema, a reserved `yjs_updates` table, §14). This
design promotes them to v2 on the free serverless deployment without adding a
paid service or a card.

## Goals

1. An Invite button (person +) beside the project chooser opens a Share dialog
   that matches the captured Prism UI: title `Share "<project>"`, email field
   + Invite, People with access, General access dropdown, Copy link with toast,
   Done.
2. Both general-access modes work and are enforced server-side:
   **Only invited users** and **Anyone with the link**.
3. Two people can type in the same `.tex` file at the same time. Changes merge
   with a CRDT; awareness renders remote cursors/selections with a name and
   colour.
4. The account/profile chip lives at the bottom-left of the editor sidebar; the
   top-right of that header is the Invite button (plus live presence avatars).
5. Give feedback opens a modal with Helpful / Needs work / optional comment /
   Send feedback, matching the captured Prism dialog.
6. No new vendor, no card, no paid tier. Still Vercel Hobby + Neon + Upstash
   REST + Backblaze B2.
7. Tests first, full suite green, then deploy. Public URL stays
   `https://spektrum-olive.vercel.app`.

## Non-goals and anti-goals

- Comments, mentions, review threads (spec §14 still defers them).
- Version-history UI; snapshot storage is unchanged (this branch's compile
  path commits `pdfRenders` only, so there is nothing new to attribute).
- Anonymous-to-account claiming / "claim anonymous projects" (Prism has it;
  we do not in this pass). A guest's edits live in the owner's project either
  way; the guest just keeps using their link.
- Email delivery. Invites are created and surfaced in the Share dialog; the
  owner copies the link manually. No mail provider is configured.
- CRDT collaboration on binary/blob documents (images, PDFs). Only text
  documents (mainly `.tex`, `.bib`, `.csv`) get Yjs rooms.
- Owner transfer, billing, Discord/beta surfaces, mobile/touch layout.
- Guests using AI, BYOK, admin, project settings, file create/delete/rename,
  or uploads. Both registered link visitors and anonymous guests may edit text,
  see cursors, compile, view PDF/logs and download the PDF; neither may use AI,
  upload/manage files, export the project or change settings.
- Any change to `main` or the VPS/Caddy path.

## Constraints that shape the design

| Constraint | Consequence |
|---|---|
| Vercel Hobby: 300 s max Function duration (no extension) | Every WebSocket closes after ≤300 s. The client must reconnect and resync from persisted state; brief reconnects are acceptable. |
| No TCP sockets in Vercel Functions | Realtime fan-out uses Upstash **REST** `PUBLISH` + `SUBSCRIBE` (the latter is SSE at `<rest-url>/subscribe/<channel>`), not `ioredis`. |
| Upstash free tier (~500K commands/month, 256 MB) | Batch Yjs persistence; one Upstash SSE subscriber per open socket (no persistent room process exists on serverless); no per-keystroke Redis writes. |
| Next.js 16.4.5 does not expose WebSocket upgrades | Use `upgradeWebSocket()` from `@vercel/functions` ≥3.10 in a route handler, with `ws` installed. Confirm the export name in the installed version during implementation (older docs call it `experimental_upgradeWebSocket`). |
| `documents.content` is the compile/export source of truth; `revisionHash` is computed server-side | Yjs state must be projected back into `documents.content` before compile/export. The client never computes the hash. |
| `proxy.ts` gates every non-public path on a Better Auth session cookie | `/share`, `/join`, `/api/realtime`, `/api/feedback` and link-cookie-bearing editor/API requests must pass the proxy; the real check stays in `resolvePrincipal`. |
| `runLocalCompile` fetches all project documents through the API before compiling | The projection barrier must flush every text document in the project, not just the target file, before `requestCompile` computes the revision. |
| Export and project duplication read `documents.content` directly | They must call the same project-wide barrier before reading, so an export after a remote edit is not stale. |
| New files start with `content: null, blobKey: null`; large text uploads use a `blobKey` | Yjs rooms exist when `blobKey === null` and the kind is a text kind (`tex`, `bib`, `csv`, inline `other`); seed from `content ?? ""`. Blob-backed files stay non-collaborative. The client hook needs the full `DocumentRecord`, not `DocumentSummary.kind`. |
| Existing `baseUpdatedAt` / 409 conflict protocol | A document with Yjs state must reject legacy PATCH saves (409 + reload) so an offline tab cannot clobber merged text. |
| Better Auth 1.7.18, signup gate in `databaseHooks.user.create.before` | Project invites are a separate concept from signup invites: they extend `hasValidInvite` for the bound email so an invitee can sign up, but never create an account themselves. |
| CSP already has `connect-src 'self'` | Verify `wss://` to the same host is accepted; add an explicit `wss:` source only if the browser rejects it. |
| Build uses webpack + BLAKE3 stub; Turbopack hangs | Do not switch the build pipeline for this work. |

## Approaches considered

**A — one architecture, both access modes, staged internally (chosen).**
One principal model (registered user or signed guest), one access-check layer,
one Share dialog, one Yjs room type. Tasks are ordered so invited mode works
before link mode is switched on, but both are designed together. Trade-off:
one large plan before anything ships. Benefit: no rework of guards or UI, and
the two modes cannot drift apart in security behaviour. This is what the owner
approved.

**B — two plans, invited mode first, link mode later.** Smaller first release,
but every route guard and the dialog get reopened; highest risk of a security
seam between the two. Rejected.

**C — managed realtime (Liveblocks / PartyKit / Convex) for sockets and
presence.** Less socket code, but another vendor, data leaving our stack, and
a real chance of hitting a card requirement. Rejected under the no-card rule.

## Decisions (the builder may assume these)

1. **Principal.** `{ kind: "user", id, role }` or
   `{ kind: "guest", id, projectId, displayName, colour }`. Everyone entering
   through a link — registered or anonymous — gets a signed, httpOnly,
   SameSite=Lax link-access cookie with 7-day expiry, HMAC-signed with
   `BETTER_AUTH_SECRET` (no new secret required). It is valid for exactly one
   project and only while the project's current share-token hash matches the
   one embedded in the cookie.
2. **Share token.** 32 random bytes, base64url in the link. SHA-256 is stored
   in `projects.shareTokenHash` for constant-time lookup; the raw token is
   sealed with the existing `sealSecret` / `openSecret` envelope helper using
   AAD `project:<id>:share-token` for domain separation from BYOK keys, and
   stored in `projects.shareTokenEncrypted`. Copy link therefore keeps working
   after the dialog is reopened. Turning link access off clears both columns, invalidating all
   link-access cookies; turning it on generates a new token.
3. **Roles.** `owner > editor > viewer`; link holders are editors. Owner keeps
   rename/duplicate/delete/share settings. Editors can edit text, compile,
   view PDFs and download. Viewers are read-only (compile/PDF/download allowed,
   no mutation, no AI). Guests behave like editors for text documents only.
   AI endpoints remain restricted to registered, non-banned users with editor
   or owner role and their own BYOK.
4. **Feedback** is stored in our own `feedback` table and rate-limited by IP.
   No third party, no email.
5. **No anonymous claiming.** A guest who later registers keeps their existing
   access through the share link; no dashboard project list is synthesised.
6. **Icons.** Add a `IconUserPlus` (person +) to `packages/ui/src/icons`; the
   rest of the icons already exist (`IconFeedback`, `IconLink`, `IconClose`).
7. **Toasts.** No toast library exists. Use a small local toast component in
   the Share dialog for the copy-link confirmation, matching Prism's
   "Copied! / successfully copied link to clipboard".
8. **Yjs room key** = `(projectId, documentId)`. Rename keeps the id, so no
   migration is needed and no connected client has to rekey; delete removes
   the Yjs rows, and a later file at the same path has a new id and starts
   empty. Binary documents have no room.
9. **Legacy single-player path stays for projects without collaborators.** A
   room is created lazily only when the project has link mode on or at least
   one `project_members` row; the editor RSC passes a `collabEnabled` flag.
   Once a path has Yjs state, legacy PATCH is rejected with 409 until those
   rows are deleted, so an offline tab cannot clobber merged text.
10. **Link visitors are not members.** No `project_members` row is created for
    link access, so they never appear in People with access and lose access the
    moment link mode is switched off. Returning after that needs a fresh email
    invite.
11. **Sharing scope.** Only the project owner can invite, change roles, revoke
    access or toggle general access. Editors/viewers may open the dialog
    read-only. Global Better Auth admins do not bypass project access.
12. **Copy link in invited-only mode** copies the plain `/u/<projectId>` URL
    with the same toast; it is not disabled.
13. **AI acceptance.** AI hunk acceptance on a collaborative document writes
    into `Y.Text` so peers see it, never through the legacy PATCH path.
14. **Role precedence.** An owner is always owner. A registered user with an
    owner row or a `project_members` row uses that role — a viewer stays a
    viewer even when visiting via a link. A link cookie grants editor only
    when the authenticated user has no membership row on that project;
    anonymous visitors get editor from the link cookie.
15. **Proxy fast-path.** `proxy.ts` must allow `/share`, `/join`,
    `/api/realtime`, `/api/feedback` and link-cookie-bearing requests to pass;
    it stays a pre-filter only. `resolvePrincipal` in the route/RSC remains
    authoritative.
16. **Guest compile artefacts.** Signing and committing render objects uses a
    project-derived `render` scope (`u/<ownerId>/render/…`), never the
    caller's identity. `commitRender` re-reads the owner from the project row
    and validates keys with `assertScopedKey(ownerId, "render", key)`.
    Storage quota for guest artefacts is charged to the guest/IP, not the
    owner.
17. **Compile flush barrier.** Before `requestCompile`, flush *all* Yjs text
    projections for the project and wait for in-flight updates, then compute
    the accepted revision. Flushing only `main.tex` would omit `.bib`/`.cls`
    and produce a revision that does not match the database.
18. **Projection writes.** Yjs projections use an unconditional authoritative
    write (`projectDocumentContent()`), not the legacy `baseUpdatedAt` save;
    the legacy PATCH route checks the Yjs room marker inside the same
    `UPDATE … WHERE` statement to avoid a check-then-write race.
19. **Feedback IP.** Rate-limit and store the trusted rightmost
    Vercel-provided hop (`x-forwarded-for`), never the client-controlled
    leftmost value; test spoofed headers.
20. **Viewer realtime.** A viewer may connect to a Yjs room and receive sync
    and awareness, but the server rejects document-update messages from them
    and the client hook is read-only. Upgrade uses `requireProjectAccess(…,
    "viewer")`; each update message uses `requireProjectAccess(…, "editor")`.
21. **Room eligibility.** A document gets a Yjs room when `blobKey === null`
    and its kind is `tex`, `bib`, `csv` or inline `other`; seed `Y.Text` from
    `content ?? ""` so brand-new files (which start `content: null`) can be
    collaborative. Blob-backed text files stay non-collaborative. Gate the
    client hook on the full `DocumentRecord` (`blobKey` and `content`), not
    on `DocumentSummary.kind`, which cannot distinguish inline from blob text.
22. **Banned link holders.** Whenever a link cookie embeds a `userId`,
    `resolvePrincipal` re-reads that user from Postgres and applies
    `assertBanState` before granting any role. Banned/suspended users get no
    access from a link cookie; add a ban + link-cookie case to the access tests.
23. **Sharing visibility.** `/api/projects/:id/sharing` and the Invite button
    / Share dialog are only for registered principals who are the owner or a
    `project_members` row. Link guests get 403 and no Invite button, even
    though their realtime role is editor for text documents.

## Data model changes (Drizzle + migration)

- `projects`: add `generalAccess` enum `invited | link` (default `invited`),
  `shareTokenHash` text unique nullable, `shareTokenEncrypted` text nullable.
- `project_invites` (new): `id`, `projectId`, `email` (citext),
  `tokenHash` unique, `role` `editor | viewer`, `createdBy`, `expiresAt`,
  `acceptedAt`, `acceptedUserId` (indexed, **not unique** — one person may
  accept invitations to several projects), `revokedAt`, `createdAt`. Single-use
  transactional redemption; uniqueness is on `tokenHash`.
- `yjs_updates` (new, the §14 hook): `id` bigserial, `projectId`,
  `documentId` uuid, `update` bytea, `createdAt`; index on
  `(projectId, documentId, id)`.
- `yjs_snapshots` (new): `projectId`, `documentId`, `state` bytea,
  `updatesThrough` bigint, `updatedAt`; PK `(projectId, documentId)`. It is
  also the **room marker**: created with the seeded state on first use, so a
  second client cannot seed a different snapshot, and its presence is what
  makes the legacy PATCH path reject a document. It bounds `yjs_updates`
  growth: compaction applies updates into state inside a transaction and
  deletes only rows with `id <= updatesThrough`.
- `feedback` (new): `id`, `userId` nullable FK, `rating`
  `helpful | needs_work`, `comment` nullable text, `createdAt`, `ip` inet
  nullable.

## Parts of the build

### 1. Identity and access control

- New `lib/access.ts`: `resolvePrincipal(headers)`,
  `requireProjectAccess(principal, projectId, needed)`, `canAccessProject`,
  `resolveRole(principal, project)` (decision 14) and `isGuestPrincipal`.
  A link cookie with a `userId` re-runs `assertBanState` (decision 22). Registered users are checked against
  `projects.ownerId`, `project_members`, and the global ban state (reuse
  `assertBanState`). Guests are checked against their signed cookie's project
  id and the live share-token hash.
- Enforce decision 20 at the WS upgrade and on every relayed update: viewers
  receive sync/awareness but cannot mutate. Add it to the access-matrix tests.
- Add a realtime bus abstraction (e.g. `packages/shared/src/realtime-bus.ts`)
  with `publish` / `subscribe`: ioredis pub/sub on VPS/dev, Upstash REST
  SSE on Vercel. Add the new rate-limit budgets to `BUDGETS`.
- Apply the guard to the editor RSC page, every `/api/projects/[projectId]/**`
  route, the compile/export/render/chat paths, and the WebSocket upgrade.
  Update `proxy.ts` first (decision 15): without it a guest is redirected or
  401'd before any of this runs.
  Update `proxy.ts` first (decision 15): without it a guest is redirected or
  401'd before any of this runs.
  In particular, `render/latest`, `render/[revision]/pdf`, `/log`, `/synctex`,
  `renders` (commit) and `snapshots` currently call `requireUser()` and use
  owner-scoped `getRender` / `getLatestRender`; they must become
  project-scoped with the access layer. Compile budgets are keyed by principal
  id (guest id or IP for anonymous visitors), and guest compile artefacts use
  upload keys scoped to the project owner so `assertScopedKey` still holds.
  `listProjects` becomes "owned OR member"; shared rows get a `Shared` marker
  in the dashboard. `getProject` becomes membership-aware.
- Keep owner-only mutations owner-only. Reject legacy document PATCH for a
  document that has Yjs state (409 with current content).

### 2. Sharing API and invite flows

- `GET /api/projects/:id/sharing` → people with access, pending project
  invites and `generalAccess`. Guests get 403 (decision 23). The **decrypted
  link is owner-only**: it is omitted entirely from non-owner responses and
  Copy link is disabled for editors/viewers. Editors/viewers otherwise see a
  read-only dialog; admins get no bypass.
- `POST /api/projects/:id/invites` → validate email + role, create hashed
  single-use 7-day token, return the join URL. `PATCH/DELETE
  /api/projects/:id/invites/:inviteId` → change role / revoke.
- `PATCH /api/projects/:id/collaborators/:userId` and `DELETE …` → role change
  / removal (owner only). `DELETE /api/projects/:id/collaborators/me` → leave.
- `PATCH /api/projects/:id/sharing` → toggle `generalAccess`; switching to
  `invited` clears both token columns; switching to `link` generates a token.
- `/share/[token]` (link mode): validate hash, then issue a signed link-access
  cookie (with `userId` for registered visitors, a generated guest identity
  otherwise), checked against the live token hash on every request. No member
  row is created. Redirect to `/u/<projectId>?p=<main or requested path>`.
  `/join/[token]` (email invite):
  require login/signup first, verify the authenticated email equals the bound
  email, then consume the invite transactionally. Redirects use relative
  `from` values only — no open redirects.
- Rate limits: link redemption, invite creation, join acceptance, WS upgrade,
  feedback submission, guest update bursts.

### 3. UI

- `project-sidebar.tsx`: remove the top `AccountMenu` avatar; add a circular
  Invite button with `IconUserPlus` that opens the Share dialog, shown only
  to registered owner/member principals (decision 23). Show up to
  three live presence avatars (+N) beside it when others are connected.
- **Mount** `sidebar/account-chip.tsx` at the bottom of `ProjectSidebar`
  (threading `user` through `EditorClient`); it currently exists but is not
  imported, so the profile stays at the top until it is actually rendered.
- Rewrite `components/info-panel/share-dialog.tsx`: fetch sharing state, list
  people with access and pending invitations, invite by email, change/remove
  roles, general-access dropdown, Copy link with toast, Done. Wire it both from
  the Tools → Share entry and the new Invite button.
- New `components/feedback/feedback-dialog.tsx`, opened from
  `dashboard/account-menu.tsx` next to `ShortcutsDialog`; POST to
  `/api/feedback`; show success/error states.
- New `IconUserPlus` in `packages/ui/src/icons/index.tsx` and its icon test.

### 4. Realtime engine

- Dependencies: `yjs`, `y-monaco`, `y-protocols`, `lib0`,
  `@vercel/functions` ≥3.10, `ws`, plus a small `y-websocket`-compatible
  server implemented against `y-protocols/sync` and `y-protocols/awareness`
  (or `y-websocket`'s server utilities if they are importable in a route
  handler — decide during the spike).
- `app/api/realtime/[projectId]/route.ts`: `GET` upgrades via
  `upgradeWebSocket`; authenticate from the request cookies, require at least
  viewer access for the connection, parse the room from a query string,
  create/load a `Y.Doc`, do sync steps 1/2, relay updates and awareness, and
  persist updates in batches. Incoming document updates require editor access
  and are rejected for viewers; awareness/cursor messages are allowed for all
  connected roles.
- On connect, only for an eligible inline-text document (decision 21, using
  the full `DocumentRecord`): if the `yjs_snapshots` marker for
  `(projectId, documentId)` is absent, seed `Y.Text` from `content ?? ""` and
  insert the marker
  (`ON CONFLICT DO NOTHING`); if the insert loses the race, discard the local
  seed and reload. Otherwise rebuild state from `yjs_snapshots.state` +
  `yjs_updates`.
- Every received update: append to `yjs_updates` (debounced/batched), publish
  to the realtime bus with an instance id, apply locally; peers apply the same
  update and forward to their local sockets. Yjs updates are idempotent and
  commutative, so at-least-once delivery is safe. Ignore echoes from the same
  instance. Flush any pending batch on socket `close` and cap batch age so a
  300 s function cutoff cannot strand unpersisted updates. Awareness is
  ephemeral: heartbeat, TTL, broadcast via the bus. Each socket holds its own
  Upstash SSE subscriber (`POST /subscribe/<channel>` with
  `Accept: text/event-stream`); spike that per-connection model against the
  free-tier limits before committing to it.
- Projection: a debounced server-side job calls unconditional
  `projectDocumentContent()` to write `Y.Text.toString()` into
  `documents.content`, bumps `projects.updated_at` and lets `revisionHash` be
  computed from the database as today. Compile already reads documents via
  the API, never the browser buffer. `yjs_updates` rows are compacted into
  `yjs_snapshots` when the pending count crosses a threshold (e.g. 200).
- Client: a `useCollabDocument` hook owns the `Y.Doc`, provider, awareness
  and `MonacoBinding`, exposes `getText()` to the editor and publishes
  cursor/selection for the presence avatars. `editor-client.tsx` switches
  between this hook and `useAutosave` based on the RSC's `collabEnabled` flag
  plus `blobKey === null && text kind` from the full `DocumentRecord`
  (decision 21), never `DocumentSummary.kind` alone. Monaco's model is still keyed by path; external Yjs changes go
  through the existing `loadValue`-style path so they do not schedule a legacy
  save.
- Reconnect: y-websocket reconnects with backoff; the server resyncs from
  persisted state. The UI shows a subtle `Reconnecting…` indicator when
  awareness/connection is lost.
- Export and duplicate: both export routes (per-project and Export-all) and
  `duplicateProject` call the same project-wide barrier before reading
  `documents.content`.
- Compile and AI: `runLocalCompile` first awaits a project-wide projection
  barrier (flush every text document, wait for in-flight updates), then calls
  `requestCompile` so the accepted revision matches the database. Remote edits
  schedule the same debounced compile as local edits; concurrent clients are
  safe because `enqueueProjectCompile` dedupes by revision and `commitRender`
  upserts on `(projectId, revisionHash)`. Guest artefacts are signed through
  a project-scoped render path (decision 16), not `/api/uploads/sign`.
  AI hunks are applied into `Y.Text` through the hook, so collaborators see
  them.

### 5. Security and abuse controls

- Tokens: 32 random bytes, hash for lookup, AES-GCM-encrypted raw token for
  Copy link, timing-safe lookup by hash.
- Signed link-access cookie: httpOnly, secure in production, SameSite=Lax,
  7 days, bound to one project and one share-token hash; HMAC with
  `BETTER_AUTH_SECRET`.
- Every mutating route and the WS upgrade re-check access; no trust in client
  props or room names. Guest budget: 60 update bursts/min, 30 WS
  upgrades/min/IP, 10 link redemptions/15 min/IP. Feedback: 3/hour/IP, keyed
  by the trusted rightmost forwarded hop (decision 19).
- Switching link access off clears the token and invalidates every link-access
  cookie (registered visitors included); removing a collaborator revokes their
  access on the next request. Copy link while in invited-only mode copies the
  plain project URL, with the same toast.
- Registering a project invite requires the authenticated email to match the
  invite's email; Google's verified-email linking (see the earlier owner
  discussion) is the intended path.
- CSP: verify `wss://` same-origin is covered by `connect-src 'self'`; if a
  browser rejects it, add the explicit `wss://<host>` source.

### 6. Testing and rollout

- TDD throughout: tests for access matrix (including viewer WS update
  rejection, role precedence, banned link holders and guest denial of
  `/sharing`), token redemption races, cookie
  signing/expiry, share API, feedback API, Yjs seed/compaction/projection,
  reconnect/resync, export-after-remote-edit on both export routes,
  blob-backed documents staying non-collaborative and newly created files
  getting rooms, and the UI dialogs/menus.
- Update `docs/serverless-deployment.md` (new env/behaviour), the design spec's
  deferral table, `TODO.md`, and a new build note if `upgradeWebSocket` needs
  a workaround.
- Deploy as one Vercel Production deploy on `free-serverless-deploy` after
  the full suite, typecheck and lint pass; smoke-test two-browser editing,
  copy link, guest join, role changes and feedback in production.

## What is left to the builder

Exact file names for the new hooks/routes, the choice between `y-websocket`'s
server utilities and a hand-rolled sync endpoint, the update-batch interval,
the compaction threshold, the presence-avatar cap, and the precise task order
within the plan. These do not change what gets built.
