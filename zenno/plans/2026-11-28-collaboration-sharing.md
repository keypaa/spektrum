# Collaboration, sharing and feedback — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Prism-style project sharing (invited-only and anyone-with-link), Yjs co-editing with live cursors, and a working Give feedback modal on the free serverless deployment without touching main.

**Architecture:** One principal/access layer governs registered users and signed link cookies; Yjs rooms are per document id on a Vercel-native WebSocket endpoint, persisted to Postgres and fanned out through Upstash REST SSE. A server-side projection writes merged text back into documents.content so compile/export keep reading the database as source of truth.

**Tech Stack:** Next.js 16.4.5 / React 19 / Drizzle / Better Auth 1.7.18 / Yjs + y-monaco + y-protocols + lib0 + y-websocket client / @vercel/functions upgradeWebSocket + ws / Upstash REST pub-sub / Vercel Hobby + Neon + B2.

**Spec:** zenno/specs/2026-11-28-collaboration-sharing-design.md (green review 2026-11-28). Read it alongside this plan; every decision numbered there is binding.

## Global Constraints

- Work only on branch `free-serverless-deploy`; never merge to main. Commit after every task.
- Node 26.13.0, pnpm 12.18.0, pinned engines; build stays `next build --webpack` with the BLAKE3 stub. Do not switch to Turbopack.
- Keep Vercel Hobby, Neon, Upstash REST, Backblaze B2. No new vendor, no card, no paid tier.
- No TCP sockets in Vercel Functions: use Upstash REST `PUBLISH` and `POST /subscribe/`channel`` with `Accept: text/event-stream`. ioredis is dev/VPS only.
- Hobby function duration is 300 s: every socket reconnects and resyncs from persisted state; flush pending batches on socket close.
- Public URL: https://spektrum-olive.vercel.app. CSP keeps connect-src self; verify wss same-origin.
- Secrets: BETTER_AUTH_SECRET, LLM_KEY_ENCRYPTION_SECRET, GOOGLE_CLIENT_*, UPSTASH_REDIS_REST_*. Never print or commit values.
- TDD: write the failing test, run it, implement, run it, commit. Full gate: `pnpm test`, `pnpm typecheck`, `pnpm lint` must be clean before deploy.
- Focused test command: `DATABASE_URL=postgres://spektrum:spektrum@localhost:5432/spektrum_unit REDIS_URL=redis://localhost:6379 S3_ENDPOINT=http://localhost:8333 pnpm exec vitest run <path>` from the repo root.
- Room key is `(projectId, documentId)`; room eligibility is `blobKey === null && text kind`, seed from `content ?? ""`.
- Roles: owner > editor > viewer; membership role wins over link cookie; link cookie grants editor only to unregistered/non-member visitors; banned users never gain access from a link cookie.
- Guests may edit text, compile, view PDF/logs and download the PDF. No AI, uploads, file management, export, settings, or sharing list.

## Review Focus

These are the five failure modes most likely to ship broken; each has a pinned test in the owning task.

1. A viewer opens a shared document and types — must not mutate text or persist an update. Task 8 test `rejects update messages from viewer principals`.
2. A banned/suspended user still holds a 7-day link cookie — must be denied on the next request/socket. Task 3 test `denies banned user with link cookie`.
3. A brand-new empty .tex and a 600 KB blob-backed .tex — first must collaborate, second must stay non-collaborative. Task 7 tests `new file with null content is eligible` and `blob-backed text is not eligible`.
4. Compile/export immediately after a remote edit — must not use stale documents.content. Task 10 test `export after remote edit contains merged text` on both export routes.
5. Link access switched off while someone is editing — access must end on the next request and the socket must close. Task 4 test `rotated token invalidates link cookies` and Task 8 test `token revocation closes sockets`.

---

## File structure

- Create: packages/db/src/collab-schema.ts (new tables/columns, re-exported by schema.ts)
- Create: apps/web/src/lib/access.ts (principal, role resolution, project guards, link cookies)
- Create: packages/shared/src/realtime-bus.ts (publish/subscribe abstraction)
- Create: apps/web/src/lib/share-tokens.ts (token generation, hashing, sealed link)
- Create: apps/web/src/lib/collab-eligibility.ts (room eligibility)
- Create: apps/web/src/lib/yjs-store.ts (Yjs state load/append/snapshot/flush)
- Create: apps/web/src/lib/use-collab-document.ts (Y.Doc + y-monaco + awareness)
- Create: apps/web/src/app/api/realtime/[projectId]/route.ts (WebSocket upgrade)
- Create: apps/web/src/app/api/projects/[projectId]/sharing/route.ts, .../invites/route.ts, .../invites/[inviteId]/route.ts, .../collaborators/[userId]/route.ts, .../collaborators/me/route.ts, .../projections/flush/route.ts
- Create: apps/web/src/app/api/feedback/route.ts
- Create: apps/web/src/app/share/[token]/page.tsx, apps/web/src/app/join/[token]/page.tsx
- Create/modify: share-dialog.tsx, feedback-dialog.tsx, project-sidebar.tsx, account-menu.tsx, proxy.ts, editor-client.tsx, page.tsx, compile-client.ts, render-commit.ts, both export routes, duplicateProject in projects.ts
- New migrations under packages/db/drizzle/ generated by pnpm db:generate

## Interfaces (shared vocabulary for all tasks)

- `type Principal = { kind: "user"; id: string; role: string } | { kind: "guest"; id: string; projectId: string; displayName: string; colour: string }`
- `resolvePrincipal(headers: Headers): Promise<Principal | null>`
- `resolveRole(principal: Principal, project: { ownerId: string; id: string }): Promise<"owner" | "editor" | "viewer" | null>`
- `requireProjectAccess(principal: Principal, projectId: string, needed: "viewer" | "editor" | "owner"): Promise<ProjectAccess>`, where `ProjectAccess = { principal: Principal; project: { id: string; ownerId: string }; role: "owner" | "editor" | "viewer" }`
- `type LinkClaims = { projectId: string; tokenHash: string; userId?: string; exp: number }`; `signLinkAccess(claims: LinkClaims): string` and `verifyLinkAccess(value: string): LinkClaims | null` (cookie name spektrum_link_access)
- `realtimeBus.publish(channel: string, payload: string): Promise<void>` and `realtimeBus.subscribe(channel: string, handler: (payload: string) => void): () => void`
- `loadRoom(projectId: string, documentId: string): Promise<Y.Doc>`, `appendUpdate(projectId, documentId, update: Uint8Array): Promise<void>`, `flushRoom(projectId, documentId): Promise<void>`, `flushProject(projectId: string): Promise<string>` (returns revisionHash)
- `projectDocumentContent(projectId: string, documentId: string, content: string): Promise<void>` (unconditional authoritative write)
- `canUseRoom(doc: DocumentRecord): boolean`, where DocumentRecord has optional `blobKey?` and `content?`; the check is `doc.blobKey == null && ["tex","bib","csv","other"].includes(doc.kind)`
- `useCollabDocument({ projectId, documentId, enabled, readOnly }): { getText(): string; loadText(text: string): void; writeText(text: string): void; applyHunks(hunks: DiffHunk[]): void; awareness: Awareness | null; status: "connected" | "reconnecting" | "offline" }`
- `POST /api/projects/:id/projections/flush` returns `{ revision: string }`; export/compile call the same `flushProject` helper server-side.

---

### Task 1: Dependencies and realtime API spike

**Files:**
- Modify: apps/web/package.json, pnpm-lock.yaml
- Create: apps/web/src/lib/realtime/api-probe.test.ts

**Interfaces:**
- Consumes: pinned toolchain from Global Constraints.
- Produces: installed packages and a guard test proving the upgrade API export exists on the installed version.

- [ ] **Step 1: Write the failing probe**

Create a vitest test asserting `typeof upgradeWebSocket === "function"` from `@vercel/functions`, `typeof createEncoder === "function"` from `lib0/encoding`, `typeof encodeSyncMessage === "function"` from `y-protocols/sync`, and `typeof Awareness === "function"` from `y-protocols/awareness`. Name it `realtime API probe`.

- [ ] **Step 2: Run it and confirm it fails on missing modules**

Run the focused command against that file. Expected: FAIL with module-not-found.

- [ ] **Step 3: Add pinned dependencies**

Run `pnpm --filter @spektrum/web add yjs y-websocket y-monaco y-protocols lib0 ws @vercel/functions@^3.10.0`; if the installed export is `experimental_upgradeWebSocket`, assert that name instead and record the alias in the test. Add a named spike sub-step that POSTs to `<UPSTASH_REDIS_REST_URL>/subscribe/<channel>` with `Accept: text/event-stream` from a Vercel-style function, confirms an SSE message arrives after a REST PUBLISH, and records the observed connection/command limits against the free tier. Also probe whether y-websocket's server utilities are importable from a Next route handler; if not, Task 8 hand-rolls the sync/awareness protocol against y-protocols. Do not add any managed-realtime vendor.

- [ ] **Step 4: Run the probe until it passes**

Expected: PASS. Note the exact export name for Task 8.

- [ ] **Step 5: Commit** `chore(realtime): add Yjs and Vercel WebSocket dependencies`

### Task 2: Schema and migration

**Files:**
- Create: packages/db/src/collab-schema.ts
- Modify: packages/db/src/schema.ts, packages/db/src/schema.test.ts
- Create: generated migration under packages/db/drizzle/

**Interfaces:**
- Consumes: none.
- Produces: `projects.generalAccess`, `projects.shareTokenHash`, `projects.shareTokenEncrypted`, tables `projectInvites`, `yjsUpdates`, `yjsSnapshots`, `feedback`.

- [ ] **Step 1: Write a failing integration test**

In schema.test.ts add `project invite schema allows the same user on two projects`: insert two project_invites rows with the same acceptedUserId and expect both to succeed; add `yjs room marker is unique per document`: inserting a second yjs_snapshots row with the same (projectId, documentId) must violate the PK. Also assert `feedback` accepts a null userId.

- [ ] **Step 2: Run it and confirm it fails** (tables/columns absent).

- [ ] **Step 3: Add schema units**

Define: projects columns generalAccess enum `invited | link` default invited, shareTokenHash unique nullable, shareTokenEncrypted nullable; projectInvites with id, projectId, email citext, tokenHash unique, role editor|viewer, createdBy, expiresAt, acceptedAt, acceptedUserId plain indexed (NOT unique), revokedAt, createdAt; yjsUpdates bigserial id + projectId + documentId uuid + update bytea + createdAt + index (projectId, documentId, id); yjsSnapshots PK (projectId, documentId) + state bytea + updatesThrough bigint + updatedAt; feedback id + userId nullable FK + rating helpful|needs_work + comment + ip inet + createdAt. Re-export from schema.ts. Run `pnpm db:generate` and `DATABASE_URL=postgres://spektrum:spektrum@localhost:5432/spektrum_unit pnpm db:migrate`.

- [ ] **Step 4: Run the test until it passes**, then `pnpm typecheck`.

- [ ] **Step 5: Commit** `feat(db): add sharing, Yjs room and feedback tables`

### Task 3: Access layer, proxy fast-path and budgets

**Files:**
- Create: apps/web/src/lib/access.ts, apps/web/src/lib/access.test.ts, packages/shared/src/realtime-bus.ts, packages/shared/src/realtime-bus.test.ts
- Modify: apps/web/src/proxy.ts, apps/web/src/proxy.test.ts, packages/shared/src/rate-limit.ts

**Interfaces:**
- Consumes: Task 2 schema.
- Produces: the Interfaces block functions `resolvePrincipal`, `resolveRole`, `requireProjectAccess`, `signLinkAccess`, `verifyLinkAccess`, `realtimeBus`, plus budgets `linkRedeem`, `shareInvite`, `wsConnect`, `feedbackSubmit`, `guestUpdates`.

- [ ] **Step 1: Write failing tests**

In access.test.ts: `owner wins over link cookie`; `viewer member stays viewer with a link cookie`; `unregistered link holder gets editor`; `banned user with link cookie is denied`; `guest with a link cookie is denied /sharing`; `rotated token invalidates an old cookie`. In proxy.test.ts add `public share, join, realtime and feedback paths pass without a Better Auth session` and `link cookie passes editor and API paths`. In realtime-bus.test.ts assert publish/subscribe round-trip with a fake REST transport and with a fake ioredis transport.

- [ ] **Step 2: Run them and confirm they fail**.

- [ ] **Step 3: Implement access.ts**

Resolve Better Auth session first; when a link cookie embeds userId, re-read the user and apply `assertBanState`. Role precedence: owner > project_members role > link-cookie editor. Cookie is HMAC-signed with BETTER_AUTH_SECRET, httpOnly, SameSite=Lax, secure in production, 7 days. Add the five budgets to BUDGETS. Implement realtimeBus with ioredis subscribe on dev and Upstash REST SSE publish/subscribe on Vercel. Update proxy PUBLIC_PATHS and matcher for /share, /join, /api/realtime, /api/feedback and link-cookie-bearing /u/ and /api/projects/ paths; proxy is a pre-filter only.

- [ ] **Step 4: Run the tests, typecheck and lint until green**.

- [ ] **Step 5: Commit** `feat(auth): principal, project access and realtime bus`

### Task 3A: Guest and member project surface

**Files:**
- Modify: apps/web/src/app/(app)/layout.tsx, apps/web/src/app/(app)/u/[projectId]/page.tsx, apps/web/src/app/(app)/page.tsx, apps/web/src/app/(app)/dashboard/dashboard-client.tsx, apps/web/src/app/(app)/dashboard/project-row.tsx, apps/web/src/app/api/projects/[projectId]/tree/route.ts, apps/web/src/app/api/projects/[projectId]/documents/route.ts, apps/web/src/app/api/projects/[projectId]/documents/[documentId]/route.ts, apps/web/src/app/api/projects/[projectId]/documents/[documentId]/rename/route.ts, apps/web/src/app/api/projects/[projectId]/documents/[documentId]/download/route.ts, apps/web/src/app/api/projects/[projectId]/compile/route.ts, apps/web/src/app/api/projects/[projectId]/render/latest/route.ts, apps/web/src/app/api/projects/[projectId]/render/[revision]/pdf/route.ts, apps/web/src/app/api/projects/[projectId]/render/[revision]/log/route.ts, apps/web/src/app/api/projects/[projectId]/render/[revision]/synctex/route.ts, apps/web/src/app/api/projects/[projectId]/render/[revision]/synctex/url/route.ts, apps/web/src/app/api/projects/[projectId]/renders/route.ts, apps/web/src/app/api/projects/[projectId]/snapshots/route.ts, apps/web/src/lib/projects.ts, apps/web/src/lib/documents.ts, apps/web/src/lib/render-store.ts
- Leave export routes unchanged here (Task 10 adds the flush call); guests are denied export.
- Test: co-located *.test.ts(x) files for each changed route/page plus apps/web/src/lib/projects.test.ts

**Interfaces:**
- Consumes: Task 3 resolvePrincipal / requireProjectAccess / LinkClaims.
- Produces: new principal-aware functions `listAccessibleProjects(principal)`, `getProjectAccessible(principal, projectId)` (result includes `generalAccess`), `listTreeForProject(projectId)`, `listDocumentRecords(projectId)` (full DocumentRecords, including content/blobKey), `getDocumentByIdForProject(projectId, documentId)`, `getDocumentByPathForProject(projectId, path)`, `getRenderForProject(projectId, revision)`, `getLatestRenderForProject(projectId)`. Existing owner-scoped functions stay as wrappers so unlisted AI/chat/tool callers still typecheck. Shared dashboard rows carry a Shared marker.

- [ ] **Step 1: Write failing tests**

Tests: `guest loads /u/:id and sees the editor`; `guest can read tree and document`; `guest can read render latest, PDF, log, synctex URL and download`; `renders/route.ts mocks both requireUser and resolvePrincipal for the registered and guest auth-shape cases`; `guest cannot PATCH a document, call chat, create/rename/delete a file or GET /export`; `viewer member gets 403 on PATCH and file create/rename/delete but can read`; `member project appears in listProjects with a Shared marker and the dashboard row renders a Shared badge`; `banned link cookie is denied on the editor page`. Pin the role needed by each named route: viewer for reads/PDF/log/download/synctex, editor for document PATCH and renders commit, owner or a registered member with editor role for file create/rename/delete (never viewer or guest), registered-only for chat, none for export by guests.

- [ ] **Step 2: Confirm the positive tests fail** with redirect-to-login or 401. The denial tests (guest cannot PATCH/chat/create/rename/delete/export, viewer 403) are regression guards that are expected to stay green from the start; do not require them to fail.

- [ ] **Step 3: Open the surface**

In `(app)/layout.tsx`, resolve the principal instead of calling requireUser: always wrap children in PreferencesProvider (shared defaults for guests, skipping the DB read/PUT) because EditorClient calls usePreferences; the settings host may be omitted for guests because its context has a no-op default. For a registered user keep the existing layout and DB-backed preferences. In the editor page skip getLlmKeyStatus and the users-by-id profile query for guests (derive guest display name from the principal, and give EditorClient/AccountChip a guest-safe user shape with optional email; hide or adapt the bottom chip for guests (Task 5). Replace requireUser() with resolvePrincipal() + requireProjectAccess() in the listed files and use the new principal-aware helpers above, EXCEPT renders/route.ts: keep requireUser() for registered callers, derive the principal as `{ kind: "user", id: user.id, role: user.role }`, and call resolvePrincipal() only when requireUser() throws (guest fallback). Its co-located test mocks both functions once, so Task 10 needs no further test edit. Do NOT change the signatures of existing owner-scoped library functions — add the new functions and leave the old ones as wrappers, so AI/chat/tools/export callers outside this task still typecheck. File creation, rename and DELETE remain owner-or-editor-member-only (never viewer or guest); AI/chat remains registered-user-only; both export routes remain owner/session-gated. Add `listDocumentRecords` to documents.ts with content/blobKey and pass it to EditorClient.

- [ ] **Step 4: Run focused tests, typecheck and lint until green**.

- [ ] **Step 5: Commit** `feat(auth): guest and member project access`

### Task 4: Share tokens, sharing API and join pages

**Files:**
- Create: apps/web/src/lib/share-tokens.ts + test; apps/web/src/app/api/projects/[projectId]/sharing/route.ts; .../invites/route.ts; .../invites/[inviteId]/route.ts; .../collaborators/[userId]/route.ts; .../collaborators/me/route.ts; apps/web/src/app/share/[token]/page.tsx; apps/web/src/app/join/[token]/page.tsx
- Modify: apps/web/src/auth/signup-gate.ts, apps/web/src/auth/oauth-gate.test.ts

**Interfaces:**
- Consumes: Task 3 access helpers and budgets; Task 2 tables.
- Produces: `createShareToken(projectId)`, `verifyShareToken(token)`, `sealedShareLink(project)`; REST endpoints listed above.

- [ ] **Step 1: Write failing tests**

Tests: `token hash lookup is constant time`; `raw token round-trips through the envelope helper with the key derived from LLM_KEY_ENCRYPTION_SECRET and AAD project:id:share-token`; `link access creates no project_members row`; `registering after guest access creates no dashboard project row`; `toggling link mode off clears hash and ciphertext and invalidates cookies`; `two concurrent invite redemptions create exactly one acceptance`; `non-owner GET /sharing omits decrypted link`; `guest GET /sharing returns 403`; `admin without membership is denied sharing mutations` (403 for invite, role change and toggle endpoints); `email invite requires matching authenticated email`; `project invite extends hasValidInvite for signup`.

- [ ] **Step 2: Confirm the tests fail**.

- [ ] **Step 3: Implement**

Token is 32 random bytes base64url; hash with SHA-256, seal raw token with the existing `sealSecret` helper and AAD `project:<id>:share-token`. Sharing GET returns people, pending invites, generalAccess; decrypted link owner-only. Owner-only mutations for invites/roles/toggle; members can DELETE collaborators/me. /share/[token] validates hash, issues the signed link cookie, redirects to /u/<projectId>?p=<path> with a relative path only. /join/[token] requires a session, verifies bound email, consumes invite in a single conditional UPDATE. Extend hasValidInvite to include project invites. Apply the new rate-limit budgets.

- [ ] **Step 4: Run focused tests, typecheck, lint**.

- [ ] **Step 5: Commit** `feat(sharing): project invites, link access and share API`

### Task 5: Share dialog, Invite button and presence avatars

**Files:**
- Modify: apps/web/src/components/info-panel/share-dialog.tsx, apps/web/src/app/(app)/u/[projectId]/sidebar/project-sidebar.tsx, apps/web/src/app/(app)/u/[projectId]/sidebar/account-chip.tsx (mount), apps/web/src/app/(app)/u/[projectId]/editor-client.tsx (thread user), packages/ui/src/icons/index.tsx
- Create: share-dialog.test.tsx, project-sidebar update in project-sidebar.test.tsx with a test that the bottom account chip is rendered and the top avatar is gone, packages/ui/src/icons/icons.test.tsx update

**Interfaces:**
- Consumes: Task 4 sharing endpoints; awareness presence from Task 9 (placeholder prop until then).
- Produces: `ShareDialog` with props { open, projectId, projectName, canManage, onClose } and a presence prop `participants: Array<{ name; colour }>`.

- [ ] **Step 1: Write failing UI tests**

Tests: dialog title `Share "New Project"`; email input + Invite disabled until a valid email; People with access lists members and pending invitations; General access dropdown has exactly `Only invited users` and `Anyone with the link`; Copy link in invited-only mode copies the plain /u/<projectId> URL; Copy link triggers clipboard write and the `Copied!` toast; owner-only link is absent from non-owner responses; guest sees no Invite button; Invite button click opens the dialog.

- [ ] **Step 2: Confirm they fail**.

- [ ] **Step 3: Implement UI**

Handle a guest-safe user shape (email optional) in the bottom account chip. Rewrite share-dialog.tsx to fetch and mutate the Task 4 endpoints. Add `IconUserPlus` to packages/ui icons and its registry test. Replace the sidebar's top AccountMenu avatar with the Invite button (registered owner/member only) and presence avatars (max 3 + count); import and mount account-chip.tsx at the bottom of ProjectSidebar, threading `user` from EditorClient. Keep the dialog wired from Tools → Share.

- [ ] **Step 4: Run focused tests, typecheck, lint**.

- [ ] **Step 5: Commit** `feat(ui): Prism-style share dialog and invite button`

### Task 6: Feedback dialog and endpoint

**Files:**
- Create: apps/web/src/components/feedback/feedback-dialog.tsx + test; apps/web/src/app/api/feedback/route.ts + test
- Modify: apps/web/src/app/(app)/dashboard/account-menu.tsx + test

**Interfaces:**
- Consumes: Task 2 feedback table; BUDGETS.feedbackSubmit.
- Produces: `FeedbackDialog` props { open, onOpenChange } and POST /api/feedback `{ rating: "helpful" | "needs_work"; comment?: string }`.

- [ ] **Step 1: Write failing tests**

Tests: Give feedback opens a dialog with `Tell the Spektrum team what worked or what needs improvement`, `Helpful`, `Needs work`, optional `Comment (optional)` and `Send feedback`; select + comment posts once; success shows `Thanks for helping improve Spektrum`; failed POST shows `Failed to send feedback`; rate limit returns 429; spoofed leftmost x-forwarded-for cannot bypass the cap.

- [ ] **Step 2: Confirm they fail**.

- [ ] **Step 3: Implement**

Create the modal with Prism's copy and two cards; account-menu uses it next to ShortcutsDialog. Route requires no session, rate-limits by the trusted rightmost forwarded hop, stores rating/comment/ip and nullable userId.

- [ ] **Step 4: Run focused tests, typecheck, lint**.

- [ ] **Step 5: Commit** `feat(feedback): feedback modal and storage`

### Task 7: Room eligibility and editor plumbing

**Files:**
- Create: apps/web/src/lib/collab-eligibility.ts + test
- Modify: apps/web/src/app/(app)/u/[projectId]/page.tsx, editor-client.tsx, editor-client.test.tsx

**Interfaces:**
- Consumes: Task 4 project access; full `DocumentRecord`.
- Produces: `canUseRoom(doc)`; EditorClient props add `collabEnabled: boolean` and keeps full document records for eligibility.

- [ ] **Step 1: Write failing tests**

Tests: `new file with null content and null blobKey is eligible`; `RSC passes role and readOnly from the resolved principal`; `blob-backed .tex is not eligible`; `image document is not eligible`; RSC passes collabEnabled true when link mode is on or a member row exists, false otherwise; editor-client selects the collab path only when collabEnabled && canUseRoom.

- [ ] **Step 2: Confirm they fail**.

- [ ] **Step 3: Implement**

Implement `canUseRoom` as `doc.blobKey == null && ["tex","bib","csv","other"].includes(doc.kind)`. Thread full DocumentRecord into EditorClient; compute collabEnabled in the page from project generalAccess and project_members and derive role/readOnly from the resolved principal, passing both down (viewer becomes readOnly). Add the selection branch (placeholder hook import in Task 9). Use collabEnabled plus canUseRoom, never DocumentSummary.kind alone.

- [ ] **Step 4: Run focused tests, typecheck, lint**.

- [ ] **Step 5: Commit** `feat(collab): document room eligibility and editor flag`

### Task 8: Realtime server, persistence and role-aware updates

**Files:**
- Create: apps/web/src/lib/yjs-store.ts + test; apps/web/src/app/api/realtime/[projectId]/route.ts + test
- Modify: packages/shared/src/realtime-bus.ts if the probe requires an alias

**Interfaces:**
- Consumes: Task 3 realtimeBus/access, Task 2 yjs tables, Task 1 API name.
- Produces: `loadRoom`, `appendUpdate`, `flushRoom`, `flushProject`; WS endpoint at /api/realtime/[projectId]?room=<projectId>:<documentId>.

- [ ] **Step 1: Write failing tests**

Tests: `first connection seeds Y.Text from content ?? "" and inserts the snapshot marker`; `second connection does not reseed`; `sync step 1 and 2 exchange state`; `update is persisted and published`; `viewer update message is rejected`; `awareness message from viewer is accepted`; `pending batch flushes on socket close`; `update is in yjs_updates before publish`;  `token revocation closes an open socket` (open a connection through the route lifecycle, rotate the token, assert the close handler fires).

- [ ] **Step 2: Confirm they fail**.

- [ ] **Step 3: Implement the store**

loadRoom: if no yjsSnapshots row, seed from document content (empty string allowed), insert with ON CONFLICT DO NOTHING, reload on conflict. Otherwise apply snapshot state then all yjsUpdates after updatesThrough. `appendUpdate` persists each update to `yjs_updates` before publishing to the bus (no unpersisted window); batching is used only for snapshot compaction, with a final flush on socket close and on max batch age. flushRoom compacts into snapshots inside a transaction, deleting only rows with id <= updatesThrough. flushProject loops every eligible document and returns the DB revisionHash.

- [ ] **Step 4: Implement the route**

GET upgrades with the Task 1 export; parse room from query; requireProjectAccess(viewer) for the connection; apply sync/awareness; requireProjectAccess(editor) for document updates; awareness/cursor messages allowed for all connected roles; publish/subscribe via realtimeBus with an instance id; ignore local echoes; store the raw cookie header at upgrade; on every awareness heartbeat (fixed 15 s interval) re-parse that stored header into a principal and call requireProjectAccess, closing the socket if access was revoked (the cookie value is unchanged by rotation, so the re-read of projects.shareTokenHash inside requireProjectAccess is what detects it); close at the Hobby duration ceiling; client reconnects.

- [ ] **Step 5: Run focused tests, typecheck, lint**.

- [ ] **Step 6: Commit** `feat(realtime): Yjs WebSocket room, persistence and viewer guard`

### Task 9: Realtime client, Monaco binding and cursors

**Files:**
- Create: apps/web/src/lib/use-collab-document.ts + test
- Modify: apps/web/src/app/(app)/u/[projectId]/editor-client.tsx, apps/web/src/app/(app)/u/[projectId]/sidebar/project-sidebar.tsx, apps/web/src/components/info-panel/share-dialog.tsx (participants prop)

**Interfaces:**
- Consumes: Task 7 selection, Task 8 WS protocol, y-monaco/y-protocols.
- Produces: `useCollabDocument` per the Interfaces block; awareness state { name, colour, position }.

- [ ] **Step 1: Write failing tests**

Tests: `remote Y.Text change updates Monaco without scheduling a legacy save`; `remote Y.Text change schedules compile like a local edit`; `collaborative AI hunk acceptance mutates Y.Text and never calls saveDocumentRequest`; `local Monaco edit creates a Yjs update`; `viewer hook is read-only and rejects local edits`; `awareness publishes cursor line/column and renders participant name and colour`; `socket close sets status reconnecting then connected after resync`.

- [ ] **Step 2: Confirm they fail**.

- [ ] **Step 3: Implement the hook**

Own one Y.Doc, WebsocketProvider, Awareness and MonacoBinding; expose getText/loadText/writeText/applyHunks/status; publish cursor/selection on change; treat viewer principals as read-only. Wire into editor-client in place of useAutosave for eligible rooms, keeping the legacy autosave for solo projects. Route acceptDiff's save through applyHunks on the Y.Text when collaborative, never saveDocumentRequest. Remote text changes schedule the same debounced compile as local edits. Feed participants into the sidebar avatars and Share dialog.

- [ ] **Step 4: Run focused tests, typecheck, lint**.

- [ ] **Step 5: Commit** `feat(collab): live cursors and Monaco/Yjs binding`

### Task 10: Projection barrier, export and guest compile path

**Files:**
- Modify: apps/web/src/lib/documents.ts, apps/web/src/app/api/projects/[projectId]/documents/[documentId]/route.ts, apps/web/src/lib/compile-request.ts, apps/web/src/lib/compile-client.ts, apps/web/src/lib/upload/client.ts, apps/web/src/lib/render-commit.ts, apps/web/src/app/api/projects/[projectId]/render-artifacts/sign/route.ts (new; leave /api/uploads/sign unchanged), apps/web/src/app/api/projects/[projectId]/renders/route.ts, apps/web/src/app/api/projects/[projectId]/export/route.ts, apps/web/src/app/api/projects/export/route.ts, apps/web/src/lib/export/build-export.ts, apps/web/src/lib/projects.ts
- Create: apps/web/src/app/api/projects/[projectId]/projections/flush/route.ts + tests

**Interfaces:**
- Consumes: Task 8 flushProject; Task 3 guest principals.
- Produces: `projectDocumentContent`, `flushProject` endpoint, project-scoped render signing and commit.

- [ ] **Step 1: Write failing tests**

Tests: `projectDocumentContent overwrites without a baseline and bumps projects.updated_at`; `legacy PATCH with a Yjs marker returns 409`; `export-after-remote-edit contains merged text` for both export routes; `export-all includes a member project` (fix build-export.ts readDocuments to be project-scoped so it does not skip shared projects); `duplicateProject copies projected text`; `runLocalCompile awaits the barrier before requestCompile`; `barrier includes an update from a socket whose compaction batch has not flushed` (export after a remote edit contains the merged text); `guest can compile through the ProjectAccess-based enqueueProjectCompile`; `non-member GET /export returns 404`; `guest render keys validate against the project owner via assertScopedKey`; `guest compile calls the project-scoped sign path and produces owner-scoped keys`; `guest can commit a render through renders/route.ts once commitRenderForPrincipal exists`; `guest compile quota is charged to guest/IP, not owner`.

- [ ] **Step 2: Confirm the positive tests fail**. `non-member GET /export returns 404` is a regression guard that already passes with the owner-scoped wrapper; do not require it to fail.

- [ ] **Step 3: Implement the barrier and writes**

Add unconditional projectDocumentContent. Make the legacy PATCH route check the yjsSnapshots marker in the same UPDATE ... WHERE. At the start of `runLocalCompile`, `await fetch("/api/projects/" + projectId + "/projections/flush")` before `requestCompile` — `flushProject` is server-only and must not be imported into the browser bundle; the barrier test mocks that fetch. Keep both export routes' existing requireUser() call so export.test.ts keeps passing; derive the registered principal from its result as `{ kind: "user", id: user.id, role: user.role }`, then call requireProjectAccess for the member check and use `buildProjectExportForPrincipal` for shared-project exports (never guest). Call resolvePrincipal only on the guest path when requireUser() throws. Keep `buildProjectExport(userId, projectId)` owner wrapper so build-export.test.ts and import/roundtrip.test.ts stay unchanged. Change buildAllExport to accept a principal and use listAccessibleProjects(principal) instead of owner-scoped listProjects(user.id). in the per-project export route, and in duplicateProject. For /api/projects/export, iterate all visible projects and call flushProject for each before buildAllExport. Add the /projections/flush route for remote clients. Keep `enqueueProjectCompile(user, …)` as the existing owner-scoped wrapper so compile-request.test.ts still passes; add `enqueueProjectCompileForPrincipal(access: ProjectAccess, mainFile, options)` that reads project/document via `projectId` directly (never `getProject(user.id, …)`) and keys compile budgets by `access.principal.id` or the guest/IP hop. Route guest/editor compiles through the new variant.

- [ ] **Step 4: Implement the guest compile path**

Implement POST /api/projects/:id/render-artifacts/sign for principals with editor access: it mints only u/<ownerId>/render/uuid.ext keys using ownerId read from the project row, never the caller id. Add an optional `signPath` to `uploadBytesToR2` in apps/web/src/lib/upload/client.ts (default `/api/uploads/sign`) and have compile-client.ts pass `/api/projects/<projectId>/render-artifacts/sign` for `kind: "render"`. keep `commitRender(user, …)` as the existing owner-scoped wrapper so render-commit.test.ts still passes; add `commitRenderForPrincipal(access: ProjectAccess, projectId, body)` that drops the caller-id owner lookup (the route owns the editor check), reads ownerId from the verified project and validates with assertScopedKey(ownerId, ...). In renders/route.ts derive the registered principal from requireUser() first and call resolvePrincipal only when it throws, so renders/route.test.ts mocks stay valid; charge storage quota to the guest id or IP (key `guest-guestId` / `ip-<forwarded-hop>`), never the owner. Leave /api/uploads/sign unchanged. Keep AI endpoints registered-user-only.

- [ ] **Step 5: Run focused tests, typecheck, lint**.

- [ ] **Step 6: Commit** `feat(realtime): projection barrier and guest compile artifacts`

### Task 11: Documentation, full verification and deploy

**Files:**
- Modify: docs/serverless-deployment.md, docs/serverless-build-notes.md (if upgradeWebSocket needs a workaround), TODO.md, zenno/specs/2026-11-07-spektrum-design.md deferral table
- No product code.

**Interfaces:**
- Consumes: all prior tasks.
- Produces: deployed production build and smoke-test evidence.

- [ ] **Step 1: Update docs**

Record the new env/behaviour, proxy public paths, WS constraints, room lifecycle and the v2 promotion in the spec deferral table.

- [ ] **Step 2: Run the full gate**

Run `pnpm test`, `pnpm typecheck`, `pnpm lint` from repo root. Expected: all green. Record the actual baseline from this run rather than asserting a fixed number.

- [ ] **Step 3: Deploy and smoke-test**

Deploy from free-serverless-deploy with `npx --yes vercel@latest deploy --prod --yes --force`. Verify /api/health, /signup, two-browser co-editing, copy link, guest join, role changes, banned-cookie denial and feedback submission at https://spektrum-olive.vercel.app. Also confirm same-origin `wss://` is allowed by `connect-src 'self'`; if the browser reports a CSP violation, add the explicit `wss://spektrum-olive.vercel.app` source in next.config.ts (Task 11 Step 1).

- [ ] **Step 4: Commit docs** `docs: document collaboration, sharing and feedback` and confirm the branch is in sync with origin and main is untouched.
