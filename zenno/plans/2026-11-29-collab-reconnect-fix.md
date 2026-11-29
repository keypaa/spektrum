# Collaboration reconnect fix implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:executing-plans natively. No subagents. Own worktree only. Never deploy.

**Goal:** Make a link-mode project's editor connect and show its document, and make "Here now" show only live presence.
**Architecture:** Deterministic reproduction with the real `y-websocket` provider, then a stable provider lifecycle and awareness-only presence.
**Tech Stack:** Next 16, React 19, yjs 13.6.33, y-websocket 3.1.0, vitest/jsdom.
**Spec:** zenno/specs/2026-11-29-collab-reconnect-fix-design.md

## Amendment (2026-11-29, authorised by owner)

The deterministic reproduction (Task 1) disproved the suspected client-side
provider-lifecycle race. The real `y-websocket` 3.1.0 client **does** send sync
step 1 on open (captured frame `[0, 0, 1, 0]`); the root cause is a wire-format
mismatch in the server route: `frameSync` added and `handleMessage` expected a
`writeVarUint8Array`/`readVarUint8Array` length prefix around the sync envelope,
but y-websocket's `messageHandlers[messageSync]` calls `readSyncMessage`
directly on the frame after the message-type varuint — there is no such prefix.
Both directions were broken; the server silently swallowed client sync frames
and the client misparsed server sync frames. Task 2's prescribed hook-lifecycle
change is therefore **replaced** by a fix to
`apps/web/src/app/api/realtime/[projectId]/route.ts` (and the route test helpers,
which had encoded the same nonstandard framing). Awareness framing was correct
and is unchanged. Task 3's presence/status fix stands as originally planned.
`use-collab-document.ts` is unchanged.

## Global Constraints
- Branch free-serverless-deploy; own worktree; no push/deploy; never main.
- Webpack build + BLAKE3 stub; no Turbopack; TDD; commit after each task.
- Focused test: `DATABASE_URL=postgres://spektrum:spektrum@localhost:5432/spektrum_unit REDIS_URL=redis://localhost:6379 S3_ENDPOINT=http://localhost:8333 pnpm exec vitest run <path>`.
- No production diagnostic logging anywhere.

## Review Focus
- Real provider must send sync step1 on open and reach `synced=true`.
- Effect re-runs must not destroy a provider still in use.
- Presence must never fall back to invited-user props.
- Status pill must not say "Reconnecting…" when connected.

---

### Task 1: Deterministic reproduction
**Files:**
- Create: apps/web/src/lib/use-collab-document.reconnect.test.tsx
- Modify: apps/web/src/lib/use-collab-document.test.tsx (shared harness helper)

**Interfaces:**
- Consumes: `useCollabDocument`, `Awareness`, real `WebsocketProvider`.
- Produces: `FakeRealtimeServer` implementing sync step1/step2/update/awareness frames.

- [ ] **Step 1: Write a failing jsdom test that mounts `useCollabDocument` with the real `WebsocketProvider` and a fake WebSocket server.** The fake server accepts a socket, parses the client's first frame with `readSyncMessage`, and replies with a sync step2 built from a seeded `Y.Doc` containing `"hello from room"`. Assert: the hook's `status` becomes `"connected"` and `getText()` returns `"hello from room"`.
- [ ] **Step 2: Run it and confirm it fails** (status stays `reconnecting` / text empty — reproduces the production symptom locally).
- [ ] **Step 3: Investigate the failure with the real provider in this test only.** If the provider never sends step1, instrument the test harness (not production code) until the cause is known. Record the cause in the report.
- [ ] **Step 4: Commit** `test(collab): reproduce reconnect failure with real provider` (test-only commit; failure is expected to remain until Task 2).

### Task 2: Stable provider lifecycle
**Files:**
- Modify: apps/web/src/lib/use-collab-document.ts, apps/web/src/lib/use-collab-document.reconnect.test.tsx

**Interfaces:**
- Consumes: Task 1 fake server.
- Produces: unchanged `useCollabDocument` interface.

- [ ] **Step 1: Write the failing assertions for the chosen fix** based on Task 3's recorded cause (e.g. "does not destroy the provider when the effect re-runs with the same room", "sends sync step1 exactly once per connection", "re-sends step1 after a reconnect").
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement the minimal lifecycle fix** in `use-collab-document.ts`: keep one provider per `(projectId, documentId)`, guard cleanup so it only destroys the provider it created when the room truly changed or the component unmounted, and force a resync on provider reconnect.
- [ ] **Step 4: Run the reproduction test and the existing hook tests until green.**
- [ ] **Step 5: Commit** `fix(collab): stabilise room provider lifecycle`.

### Task 3: Presence and status
**Files:**
- Modify: apps/web/src/app/(app)/u/[projectId]/editor-client.tsx
- Test: apps/web/src/app/(app)/u/[projectId]/editor-client.test.tsx

- [ ] **Step 1: Write failing tests:** (a) with collab enabled and empty awareness, "Here now" renders no avatars (does not fall back to RSC `participants`); (b) with awareness participants present, those avatars render; (c) `collab.status === "connected"` does NOT render "Reconnecting…"; (d) `reconnecting` renders "Reconnecting…"; (e) `offline` renders "Offline".
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement** — `visibleParticipants = liveParticipants` only; add a distinct status label for `connected` (e.g. "Live" or no pill per existing design), keep the other three exact strings.
- [ ] **Step 4: Run focused tests, typecheck, lint until green.**
- [ ] **Step 5: Commit** `fix(collab): presence from awareness only and correct status pill`.

### Task 4: Full gate
- [ ] Run `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm --filter @spektrum/web build` with the exact env prefix. Report actual counts. Do not deploy.
