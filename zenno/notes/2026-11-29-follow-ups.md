# Follow-ups after the collaboration/sharing release (2026-11-29)

Deployed to `https://spektrum-olive.vercel.app` from `free-serverless-deploy`
(latest `0d9dbf1`; collaboration merge `a750ddf`). `main` untouched. Migration `0005_strange_giant_man`
applied to Neon. These items are deliberately deferred.

## A. Residual code minors from the final review

1. **Realtime room eligibility checked before authentication.** In
   `apps/web/src/app/api/realtime/[projectId]/route.ts` the GET handler validates
   `?room=<documentId>` eligibility before `resolvePrincipal` /
   `requireProjectAccess`. Someone who knows a `(projectId, documentId)` pair can
   distinguish an ineligible document (400) from an eligible-but-forbidden one
   (401/403) — a small unauthenticated existence/kind oracle. Fix: move the
   eligibility check after the access check.
2. **`flushProject` is O(N) round-trips and not fully transactional.** In
   `apps/web/src/lib/yjs-store.ts` it loops per document (flush marker SELECT +
   roomText + re-read), and the projection write + `projects.updated_at` bump in
   `projectDocumentContent` are two statements. Low impact because the revision
   hash is content-based; a concurrent barrier can double-bump `updated_at`. Fix:
   batch marker lookups with `inArray`, compare against the final re-read, and
   wrap projection + touch in one transaction.
3. **Known timing flake in `editor-client.test.tsx`.** The test
   `never pushes fetched DB content into Monaco while loading a room document`
   failed once on a merged-tree full run and passed on focused and subsequent
   full runs. Stabilise it (avoid the timing dependency) when convenient.
4. **Smaller polish items fixed in the final wave** are already done; nothing
   further needed there.

A full ledger of every ruling and deferred minor from the build lives in the
SDD workspace (gitignored scratch) at
`.superpowers/sdd/2026-11-28-collaboration-sharing/progress.md` in the
`collab-sharing` worktree. Capture anything still relevant into this file before
that worktree is removed.

## B. Live checks still to do (need real credentials / two browsers)

1. **Two-browser collaboration smoke test** — open the same project as owner and
   invited editor in two browsers; type simultaneously, confirm merged text,
   remote cursors with names/colours, and presence avatars. This is the only
   coverage missing for the real `MonacoBinding` (unit tests use a faithful fake
   because jsdom cannot host Monaco).
2. **Real Vercel WebSocket upgrade** — confirm `/api/realtime/<projectId>` upgrades
   on the hosted function, that the 300 s Hobby duration close happens, and that
   the client reconnects and resyncs (reconnect step-2 durability is unit-tested
   but only simulated at Vercel).
3. **Upstash REST SSE fan-out** — the live spike was credential-gated and skipped;
   run `POST <rest-url>/subscribe/<channel>` with `Accept: text/event-stream`
   against real credentials and record observed connection/command limits. The
   documented limits (~500K commands/month, 256 MB) are not measurements.
4. **CSP `wss:` confirmation** — same-origin `wss:` is expected to be covered by
   `connect-src 'self'`. Confirm in the browser console; if a violation appears,
   add `wss://spektrum-olive.vercel.app` to `next.config.ts`.
5. **`/projections/flush` abuse check** — it is an idempotent internal RPC with no
   same-origin guard; confirm it cannot be usefully abused from a public origin.
6. **Role downgrade live check** — demote an editor to viewer while their socket is
   open; confirm the 4404 close triggers `router.refresh()` and the editor becomes
   read-only without dropping keystrokes.
7. **Registered link visitor end-to-end** — open a share link while signed in as a
   non-member; confirm the editor loads (fixed in the final wave) and that a
   rotated/turned-off link falls back to the normal session rather than signing
   the user out.

## C. New ideas the owner raised (not yet designed or planned)

1. **Ctrl+K inline AI assistant in the editor** (Prism screenshot: an inline
   "Press ctrl K to ask AI" affordance at the cursor plus a menu with
   Proofread / Comment / Move to file / Edit with AI). Needs its own brainstorming
   + design before implementation; likely builds on the composer/AI tool layer.
2. **LaTeX completion helper** (Prism screenshot: Monaco suggest widget with
   `\paragraph{}`, `\parallel`, `\parbox`, snippet `TM_SELECTED_TEXT`, "Show More
   (Ctrl+Space)"). Explore Monaco completion providers and the existing language
   registration in `apps/web/src/editor/languages`.
3. **Loading screens / skeletons.** No explicit loading UI was built. Check the
   editor RSC page, dashboard, PDF pane and info panel for `loading.tsx` /
   suspense boundaries and add skeletons where a real wait is visible. Verify
   against Next.js 16 docs before changing conventions.
4. **Shared files visibility.** Confirm (and test) that a file uploaded to a
   shared project is visible to invited members and link visitors. The document
   and download routes are project-scoped with `viewer` access, so it should work;
   add an explicit integration test and a two-browser check.
5. **Email invite for a person with no account.** Project invites extend
   `hasValidInvite` for signup, and `/join/[token]` requires a session and a
   matching email. Confirm the end-to-end path: invited person signs up with the
   bound email, lands on `/join/[token]`, becomes a member. Document the flow in
   the Share dialog helper text and test it; consider what happens if they sign up
   with a *different* email than the invite.
6. **Pasted images must not become project documents.** Prism adds pasted chat
   images to the uploaded documents; we deliberately store chat attachments in a
   separate chat-image scope. Verify with an integration test that pasting an
   image into the composer creates a chat attachment only, never a document row,
   and does not show up in the file list or compile inputs.
7. **Ctrl+K and completion overlap.** Both new editor affordances touch Monaco
   keybindings/completions; design them together to avoid keybinding conflicts.

## D. Fixed on 2026-11-29 after the owner's production test

- Email invites now return a copyable `/join/<token>` link in the Share dialog
  (shown immediately after creation; no email provider exists).
- People/pending invites now have can-view/can-edit/remove menus for the owner.
- Share link redemption moved into `GET /api/share/redeem` (a Route Handler)
  because Next 16 forbids `cookies().set()` inside a Server Component page.
- `/u/[projectId]` SSR crash (`window is not defined` from `y-monaco`) fixed by
  aliasing `y-monaco` to a server-only stub in `next.config.ts` for server
  builds; the real binding still loads in the browser.
- `/api/share/redeem` added to the `proxy.ts` public pre-filter.

## E. More ideas added by the owner (2026-11-29)

8. **Live formula preview / visualisation in the editor** (Prism screenshot: a
   floating KaTeX-rendered card for the formula under the cursor — e.g. a
   `skewness(X)` display-math block — with a close button). Reuse the existing
   `katex` dependency and the editor's TeX language support. Decide the trigger
   (cursor position, selection, or explicit key), placement, and compile/log
   interaction in a design before building.
9. **Inline AI menu next to the cursor** (Prism screenshot: Proofread / Comment /
   Move to file / Edit with AI with a selection highlighted). This is the same
   surface as idea 1 but with concrete actions. Note that Comment and Move to
   file are deferred features in the main spec, so scope them deliberately.
10. **"Press ctrl K to ask AI" inline ghost text** (Prism screenshot: placeholder
    inside the editor at the cursor, not a floating button). Same feature as 1/9;
    capture the exact copy and placement from the screenshot.
11. **A project chat that appears when a project has contributors.** The owner is
    currently coordinating through `main.tex` with collaborators — they want a
    dedicated chat among contributors so discussion does not pollute the document.
    Need to decide: show the Chats tab only when there is more than one member,
    or always show it; whether link guests can post; persistence/model reuse
    (existing chat threads are AI threads, so a separate team-chat model may be
    needed). This is a genuine design question, not a small UI tweak.

These all touch Monaco / the editor shell / the composer, so they must be
planned together to avoid keybinding and layout conflicts — especially 1/3/9/10
(Ctrl+K, completions, inline AI menu, ghost text).

12. **PDF selection should highlight the corresponding LaTeX source.** Prism
    (screenshot: selected text on PDF page 5 highlights lines 195–199 in
    `main.tex`) performs backward SyncTeX: select text in the compiled PDF and
    the matching source lines are highlighted/revealed in the editor. Spektrum
    already has a SyncTeX map and a `Go to PDF` jump (editor → PDF) via
    `use-sync-jump` / `use-sync-scroll`; the backward direction (PDF → editor)
    is missing. Need to decide the selection trigger (mouse-up vs. explicit
    action), how to handle multi-line/multi-page matches, and what happens
    when no SyncTeX map is available. Add to the Monaco/editor planning batch
    since it touches `pdf-pane.tsx` and `editor-client.tsx`.

13. **Owners stuck on "Reconnecting…" with empty editor in link-mode projects
    (reproduced 2026-11-29, still open).** Reproduced on
    `f66b8be9-…` in a clean browser tab: status pill shows "Reconnecting…",
    Monaco has 1 empty line, no console errors. Evidence gathered:
    - Server room state is correct (`yjs_snapshots.state` decodes to the full
      10,737-character `main.tex`); no pending `yjs_updates`.
    - A raw WebSocket to `/api/realtime/...` opens and receives valid sync
      frames (step1 12 bytes, step2 10,767 bytes, awareness 107 bytes).
    - The client hook DOES construct `WebsocketProvider` (patched constructor
      logged multiple `new WebSocket` calls) — earlier "no WS" network captures
      were a tooling artifact; CDP did not report WS upgrades.
    - With temporary diagnostics deployed: server logged `server hello` on each
      connection but NEVER logged an incoming sync frame — the client provider
      opens the socket but never sends sync step1.
    - y-websocket's client `onopen` sends step1 only if `provider.ws === websocket`;
      the twice-constructed provider (React StrictMode / Fast Refresh) and
      `provider.destroy()` in cleanup are the prime suspects.
    - The "Here now" avatars are also wrong: `visibleParticipants` falls back
      to the RSC participant list whenever awareness is empty, so it shows
      invited people instead of only people actually on the page.
    - Temporary `COLLAB-DIAG` logging was added, used, and fully removed; final
      clean deploy `spektrum-lsr8mo7y3` is live and health is green.
    Next step: reproduce in dev with the diagnostics re-applied locally (never
    in production again), or fix the suspected double-mount directly: remove
    `provider.destroy()` from cleanup when another effect has already replaced
    the instance, and never fall back to the RSC participants for "Here now".

## Smoke test results (2026-11-30)

- Two tabs on the same account (separate Yjs clients) both opened the link-mode project:
  - Status pill absent (connected) on both; no "Reconnecting…" after reload.
  - Document rendered (57 lines) on both.
  - Presence avatars = 2 in each tab → awareness fan-out across clients works.
  - `/share/<token>` redeemed and redirected to the editor with the link cookie set.
  - Compile status **Compiled** (TS1/cm-super font fix verified on the real document).
- Not covered: real two-person typing/merge (automation cannot type into Monaco; needs two
  profiles), long-lived 300 s WS reconnect, real Upstash SSE limits, CSP `wss:` in a browser.

## Follow-up progress

- 2026-11-30: A1 (room eligibility before auth) FIXED in commit c04a765 — eligibility now
  runs after resolvePrincipal + requireProjectAccess; anonymous callers get 401, not 400.

- 2026-11-30: A2 (flushProject O(N)/transaction) FIXED in commit 566f8a0 — batched marker
  lookup, per-row current-content compare, projection+touch in one transaction, no-op barrier
  no longer bumps updated_at. Full gate 1456 passed / 9 skipped; deployed to
  https://spektrum-olive.vercel.app (health ok).

- 2026-11-30: Flaky tests FIXED in commit f142706 — (a) editor-client: a late RSC refresh
  for a tab the user already left no longer clobbers the active tab's buffer/baseline
  (real bug, 8/8 focused runs green); (b) build-export: the "already-listed" test now
  uses the deterministic `projectId` instead of an unordered `.limit(1)` pick. Two
  consecutive full gates green (1456 passed / 9 skipped); deployed; health ok.

## Follow-up progress (2026-12-01)

- Ctrl+K inline AI prompt SHIPPED. Design `zenno/specs/2026-12-01-ctrl-k-inline-ai-design.md`,
  plan `zenno/plans/2026-12-01-ctrl-k-inline-ai.md`; implementation commits `0bb7aa7`,
  `5733a1c`, `e4fba36`, `8964337`, `92b4b4a`, merged as `59a9a7d` and deployed to
  `https://spektrum-olive.vercel.app` (`spektrum-qxj6lc4ef…`, health ok). Root cause:
  Monaco's standalone keybinding service calls `stopPropagation()` on Ctrl+K chords, so
  the shell's bubble-phase window listener never fired; fixed by capture-phase handling.
  Full gate: 1468 passed / 10 skipped; typecheck, lint, webpack build clean. Production
  browser probe confirmed: menu appears, hint reads "Press Ctrl K to ask AI", inline input
  is focused, Enter sends into the existing thread and closes the menu.
- New minor follow-ups from review (deliberately not folded in): Ctrl+F / Ctrl+S bubble-phase
  handlers have the same Monaco-swallow weakness; inline prompt textarea does not auto-grow
  on Shift+Enter; `closeInlineMenu` is recreated each render; Escape is handled both in the
  textarea and the window capture listener.
- Throwaway production accounts used for verification: `ctrlk-probe-1796128743921@example.com`
  (blank project) and a `ctrlk-final-…@example.com` account, both with dummy LLM keys.
  Safe to delete.

- 2026-12-04: Ctrl+K UI restyle SHIPPED. Design `zenno/specs/2026-12-03-ctrl-k-ui-design.md`,
  plan `zenno/plans/2026-12-03-ctrl-k-ui-restyle.md`; merged as `de51f33`, ghost fix `0af4faa`,
  deployed `spektrum-p3eeri7bv…` (health ok). Ghost text now renders on any empty line via a
  collapsed Monaco injected-text decoration with `showIfCollapsed: true`; popup is a vertical
  card (`w-72 flex-col`) with eye/chat/file/sparkle icons, 15px grey labels, separated Edit with
  AI row + arrow, prompt row at bottom, and no embedded hint. Full gate 1480 passed / 9 skipped;
  typecheck/lint/build clean. Production browser probe confirmed ghost text and card structure.
  Throwaway verification account: `ctrlk-ui-…@example.com` (dummy LLM key); safe to delete.
