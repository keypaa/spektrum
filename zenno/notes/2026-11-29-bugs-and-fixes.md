# Bugs found and fixed on 2026-11-29

All work happened on `free-serverless-deploy`. `main` was never touched. This
document records what broke during the collaboration/sharing release, the
root cause of each bug, and the fix that shipped.

---

## 1. Share link returned a 500 error ("This page couldn't load")

**Symptom:** opening a copied `/share/<token>` link showed Next.js's generic
error page (digest `1292625569`).

**Root cause:** `apps/web/src/app/share/[token]/page.tsx` was a Server Component
that called `cookies().set(...)`. Next 16 forbids setting cookies during Server
Component rendering — cookies can only be modified in a Server Action or Route
Handler. The Vercel log was explicit: `Cookies can only be modified in a Server
Action or Route Handler`.

**Fix:**
- Added `GET /api/share/redeem` (a Route Handler) that validates the token,
  rate-limits, signs the link-access cookie with `NextResponse.cookies.set`, and
  redirects to `/u/<projectId>?p=<path>`.
- The page now only validates the token (for the friendly error UI) and
  redirects to the redeem handler.
- Added `/api/share/redeem` to the `proxy.ts` public pre-filter — without it the
  handler returned 401 for anonymous visitors.
- Tests: `api/share/redeem/route.test.ts` (cookie + redirect, guest vs signed-in,
  bad token) and rewrote `share/[token]/page.test.tsx`.

**Deploy:** `spektrum-67oku7q0e…` (first attempt), then `spektrum-qwd9s7cre…`
after the proxy fix.

---

## 2. Email invites were created but the invitee had no link

**Symptom:** the Share dialog said "Invitation sent to …" and listed a pending
invite, but no email was sent (no mail provider by design) and the API's
`/join/<token>` URL was discarded by the UI. The invited person could not join.

**Root cause:** `POST /api/projects/:id/invites` returned `{ invite, url }`; the
client read only `invite`. The server stores only `sha256(token)` for invites, so
the URL cannot be reconstructed later from the list endpoint.

**Fix:** the Share dialog now keeps the URL returned at creation time and shows
a **Copy invite link** button on that pending row, with helper text telling the
owner to send it manually. (The Share link mode's token is stored encrypted, so
its Copy link works after reopening; email invites are intentionally shown once.)

---

## 3. No way to change or remove people from a shared project

**Symptom:** People with access was read-only; Prism's menu offers
can-view/can-edit/remove.

**Root cause:** the PATCH/DELETE collaborator and invite endpoints existed but
the UI never called them.

**Fix:** added `AccessMenu` (can view / can edit / remove) for each person and
pending invite, wired to those endpoints, owner-only; the owner row has no menu.
Registered viewers still see the Share dialog read-only.

---

## 4. Editor page 500 on `/u/[projectId]` ("window is not defined")

**Symptom:** production error `ReferenceError: window is not defined` when
rendering the editor page; also a `Yjs was already imported` warning.

**Root cause:** `use-collab-document.ts` statically imported `y-monaco`, which
imports Monaco's `editor.api.js` — that module touches `window` at import time.
Client components are server-rendered by Next 16, so the import crashed the
server render.

**Fix:** added a webpack `isServer` alias mapping `y-monaco` to a tiny server
stub (`apps/web/src/lib/compile/y-monaco-server-stub.js`). The real binding is
only constructed in the browser inside `useEffect`. (The separate `Yjs was
already imported` warning came from two Yjs copies in the server graph; it was
not the cause of the 500 and was not fully eliminated.)

---

## 5. Compile Logs flooded by repeated engine warnings

**Symptom:** after importing a Prism project, Logs showed dozens-to-thousands
of identical lines: `pdfTeX warning: /bin/busytex (file /texlive/.../fonts/map/
pdft…)`. Real warnings were pushed out of the 200-entry cap.

**Root cause:** the Siglum/BusyTeX WASM engine emits a benign font-map warning
once per font. `parseDiagnostics` treated every duplicate as a separate
diagnostic and capped at 200.

**Fix:** `parseDiagnostics` now folds exact duplicate lines into one diagnostic
with a `(repeated N times)` suffix. Distinct warnings/errors are untouched.
Test: `wasm-engine.test.ts` "collapses repeated identical pdfTeX font-map
warnings…".

**Deploy:** `spektrum-8475vl5ya…`.

---

## 6. Production share link redeploy attempts / failed deploy

**Symptom:** one `vercel deploy` failed with `Command "pnpm --filter @spektrum/web build" exited with 1`.

**Root cause:** while adding temporary diagnostics I used
`provider.on("open", ...)`, which is not a valid event on y-websocket's
`WebsocketProvider` (`TS2345`). The diagnostic code was later removed entirely.

**Fix/lesson:** typecheck every diagnostic change before deploying, and never
deploy temporary logging to production. A following deploy succeeded, then a
final clean deploy removed all diagnostics.

---

## 7. Inline AI "Move to file" could duplicate content on partial failure

**Symptom (found in review, before release):** the destination file was created
and saved first; if the source removal then failed (409, live-room marker,
network), the new file kept the text while the source was unchanged, and the
next attempt was blocked by the duplicate-path guard.

**Root cause:** non-atomic two-step operation with no compensation.

**Fix:** capture the created document and delete it if the source PATCH fails
(best-effort), validate quote/path server-side, re-assert destination
non-existence inside the create context, and ignore selections whose path is no
longer the active file. Tests pin each case.

---

## 8. "Here now" showed invited people instead of people on the page

**Symptom:** after removing a collaborator, "Here now" still showed two avatars.

**Root cause:** `editor-client.tsx` used
`visibleParticipants = liveParticipants.length > 0 ? liveParticipants : participants`
— when awareness was empty (because the room never synced), it fell back to the
RSC participant list, which is the invited-member list.

**Fix:** `visibleParticipants = liveParticipants` only; the RSC `participants`
prop is deprecated and unused. Test pins the empty-awareness case.

---

## 9. THE BIG ONE: permanent "Reconnecting…" and empty editor

**Symptom:** owners of link-mode projects saw a permanent "Reconnecting…" pill,
an empty Monaco buffer, and compile failures; shared presence never appeared.
This also caused bug 8's stale avatars (empty awareness → RSC fallback).

**Investigation evidence:**
- Server room state was correct: `yjs_snapshots.state` decoded to all 10,737
  characters of `main.tex`; no pending `yjs_updates`.
- A raw WebSocket to `/api/realtime/...` opened and received valid frames:
  sync step1 (12 bytes), step2 (10,767 bytes), awareness (107 bytes).
- With temporary diagnostics: the server logged `server hello` on every
  connection but never received a sync frame from the client.
- The client hook did construct `WebsocketProvider` repeatedly (patched
  constructor logged multiple `new WebSocket` calls) — a reconnect loop. No
  console errors. CDP network capture did not report WS upgrades, which
  initially made it look like no socket was opened at all.

**Root cause (found by the implementation agent, verified against
`node_modules/y-websocket@3.1.0`):** the sync wire format was wrong on both
directions and the server's own tests encoded the same wrong format.
- Real y-websocket writes `[messageSync, syncType, …]` — the sync message bytes
  follow the message-type varuint directly, with no length prefix. Its
  `messageHandlers[messageSync]` calls `readSyncMessage(decoder, …)` directly.
- Our route's `frameSync` wrapped the sync bytes in `writeVarUint8Array`, and
  `handleMessage` read them with `readVarUint8Array`, consuming the syncType as
  a length. Step 1 `[0,0,1,0]` was silently discarded; the frames we sent were
  misparsed by the client, so `synced` never became true.
- Awareness framing was correct and unchanged.

**Fix:**
- `frameSync` writes the message-type varuint then appends the sync bytes
  directly.
- `handleMessage` reads `syncType` straight from the post-type decoder.
- All durability, role, editor-guard and revocation behavior unchanged.
- Route tests and the new fake server now use the real wire shape.
- Added a deterministic reproduction test using the **real** `WebsocketProvider`
  (only `y-monaco` is mocked) against a fake realtime server; it failed before
  the fix and passes after.

**Why CI missed it:** every server test used the same hand-written framing
helper as the server, so client and tests agreed with each other but not with
the real y-websocket client. Lesson: test protocol code against the real peer
library, not a helper that mirrors the implementation.

**Deploy:** `spektrum-k795anp01…`; verified in a fresh browser tab — no status
pill, 60 lines of the real `main.tex` rendered.

---

## State at the end of the day

- Production: clean deploy `spektrum-k795anp01`, `/api/health` green, no
  diagnostic logging, temporary debug tabs closed.
- `free-serverless-deploy` HEAD `26fac77` (plus the docs commit), pushed;
  `main` untouched at `c14d300`.
- Merged: collaboration/sharing release, inline AI (Plan 1), reconnect fix.
- Not started: Plans 2–5 (completions/formula preview, PDF back-sync,
  contributor chat, loading screens/verification) — designs and plans written
  and committed.
- Worktrees preserved: `collab-sharing`, `plan-1-inline-ai`,
  `collab-reconnect-fix`.
- Remaining known issues and ideas are in `2026-11-29-follow-ups.md`.

---

## 10. Compile died at PDF font embedding (`tcrm1095` / `term1095` not found)

**Symptom:** documents using `siunitx` (e.g. `\sisetup{group-separator = {\,}}`)
compiled all pages and embedded figures, then failed with
`!pdfTeX error: /bin/busytex (file tcrm1095): Font tcrm1095 at 600 not found`
and `Fatal error occurred, no output PDF file produced!`. The missing font name
varied between compiles (`term1095`, `tcrm1095`).

**Root cause:** `\,` in text mode resolves to the TS1 text-companion font. The
engine ships `tcrm1095.tfm` but **no Type1 `.pfb`** for it; the Type1 fonts live
in the **deferred `cm-super` bundle** (60 MB, 422 files), which was never mounted.
pdfTeX fell back to rasterising a 600-dpi bitmap font, which the WASM engine
cannot do. The 4,594 repeated `pdfTeX warning ... pdftex.map` lines were a
separate font-map duplication issue, not the cause.

**Fix:** `apps/web/src/lib/compile/wasm-engine.ts` now constructs the compiler
after seeing the source and passes `eagerBundles: { pdflatex: ["cm-super"] }`
when the document needs TS1 fonts (siunitx, textcomp, `\thinspace`, T1 fontenc).
If the engine still reports a missing font, it rebuilds with cm-super and retries
once. Tests in `wasm-engine-sdk.test.ts` pin all three paths.

**Deploy:** `spektrum-omh7oy9hw`; verified on the affected project — status
**Compiled**, PDF canvas rendered.
