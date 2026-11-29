# Collaboration reconnect fix — design

Date: 2026-11-29. Status: proposed. Branch: free-serverless-deploy.

## Intent
Owners of link-mode projects get a permanently "Reconnecting…" editor with an
empty Monaco buffer, and the Share dialog's "Here now" shows invited people
instead of only people actually on the page. Both must be fixed before the
remaining feature plans are built.

## Proven facts (production, 2026-11-29)
- Server room state is correct: `yjs_snapshots.state` decodes to all 10,737
  characters of `main.tex`; no pending `yjs_updates`.
- A raw WebSocket to `/api/realtime/<project>?room=<project>:<doc>` opens and
  receives valid frames: sync step1 (12 bytes), sync step2 (10,767 bytes),
  awareness (107 bytes).
- With temporary server diagnostics: every connection logged `server hello`,
  but no incoming sync frame ever arrived — the client opens the socket but
  never sends sync step1.
- The client hook constructs `WebsocketProvider` repeatedly (patched
  constructor logged multiple `new WebSocket` calls) — a reconnect loop.
- No console errors. Client diagnostic logs did not surface in the captured
  console, so the exact client-side branch is still unproven.
- "Here now" falls back to the RSC `participants` prop whenever awareness is
  empty (`editor-client.tsx` `visibleParticipants`), so it shows invited
  people, not live presence.

## Goals
1. Add a deterministic test that uses the REAL `y-websocket` provider against a
   fake WebSocket server implementing our handshake, so the failure is
   reproducible locally and the fix is pinned.
2. Make the provider lifecycle stable: exactly one provider per room, no
   destroy/close race across effect re-runs, and a forced resync when a socket
   reconnects.
3. "Here now" reflects awareness only; never the RSC participant list.
4. Status pill distinguishes connecting / reconnecting / connected / offline.

## Non-goals
- No new vendor, no card, no server rewrite. The wire protocol is proven good.
- No change to auth, compile, export, or the five feature plans.

## Constraints
- Next 16 client components are server-rendered; Monaco/y-monaco stay aliased
  to a server stub.
- Webpack build + BLAKE3 stub; TDD; one worktree, one native subagent.
- Production diagnostics must never be deployed again.

## Approaches
- Symptom fix (retry until synced): rejected — hides the real race.
- Replace y-websocket with a hand-rolled client: rejected — larger surface,
  and the server protocol is already proven. Chosen: deterministic test +
  stable provider lifecycle.

## Left to builder
Exact test names, the lifecycle guard, and task order are in the plan.
