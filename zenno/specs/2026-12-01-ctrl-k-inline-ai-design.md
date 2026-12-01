# Ctrl+K inline AI prompt — design

Date: 2026-12-01. Status: proposed (owner decisions recorded). Branch: free-serverless-deploy.

## Intent and why

Owner tested the deployed build and confirmed Ctrl+K does nothing. Prism shows an
inline AI affordance at the cursor: an option menu with Proofread / Comment /
Move to file / Edit with AI plus an editable prompt row ("Enter prompt to
modify") and a Send button, with a "Press ctrl K to ask AI" hint at the caret.
Spektrum's Plan 1 shipped the four buttons but wired Ctrl+K only to the
right-pane composer — and that wiring is dead in real browsers. This pass makes
the shortcut work and turns it into the Prism-style inline prompt surface.

## Root cause (verified in Chromium against production)

- `apps/web/src/app/(app)/u/[projectId]/editor-client.tsx:1052-1067` registers a
  `keydown` listener on `window` in the **bubble** phase.
- Monaco's standalone keybinding service
  (`node_modules/monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js:235-241`)
  resolves Ctrl+K as a chord prefix and calls `stopPropagation()` on the editor
  container. The app listener therefore never sees the event when focus is in
  Monaco. The existing unit test passes only because it dispatches directly on
  `window` with `fireEvent`, bypassing the DOM path.
- Browser evidence: capture-phase log shows `k ctrl=true`, bubble-phase log does
  not; "Ask anything" stays empty and focus moves to Monaco's
  `textarea.ime-text-area`.
- **Fix:** register the Ctrl+K handler in the **capture** phase on `window` and
  call `preventDefault()` / `stopPropagation()` when matched, before Monaco can
  consume it. The regression test fires the key from inside the editor DOM with
  an ancestor `stopPropagation` listener, so it fails against today's code.
- Scope: Ctrl+K only. The same weakness likely affects the bubble-phase Ctrl+F
  and Ctrl+S handlers; record as a separate follow-up, do not fix here.

## Decisions (owner)

1. Ctrl+K opens the existing Monaco-anchored inline menu with an editable prompt
   row; it no longer merely prefills the composer.
2. With no selection: menu still opens, selection-only buttons stay disabled,
   and a typed prompt applies to the **whole active file** (pinned path, no
   selection range). An inline "Press ⌘/Ctrl K to ask AI" hint appears at the
   caret.
3. With a selection: the four existing actions remain; the prompt row sends with
   that path + line range pinned, exactly like "Edit with AI".
4. Prompts sent inline append to the **existing AI thread** in the right pane via
   `ChatController.send`. No new thread store and no conversation reset; an
   in-flight stream is left untouched.
5. Keep all four buttons: Proofread / Comment / Move to file / Edit with AI.
6. Repeated Ctrl+K focuses and selects the inline prompt input; Escape closes
   the menu and returns focus to Monaco.
7. Enter sends, Shift+Enter inserts a newline; the Send button works too.
8. Root-cause keyboard fix is part of this plan, not a separate hotfix.

## Goals / non-goals

Goals: a working Ctrl+K in every focus context; Prism-like inline prompt and
hint; capture-phase regression test; no regressions to Yjs, compile, export,
auth, or the existing composer.
Non-goals: new AI provider; new chat store; mobile layout; changes to `main`;
Ctrl+F / Ctrl+S key fixes; changing the comment or move-to-file APIs.

## Constraints

- Monaco 0.57, Next 16 App Router, React 19, webpack build with BLAKE3 stub.
- Reuse `InlineAiMenu`, its content-widget anchor, and `ChatController.send`.
- One plan → one worktree → one native subagent; no sub-subagents; test DBs not
  shared concurrently. Work only on `free-serverless-deploy`.
- TDD; focused vitest command with the pinned DATABASE_URL / REDIS_URL /
  S3_ENDPOINT; commit per task; full gate before handoff.

## Approach

- Replace the static `Ctrl K` kbd badge with a real prompt row inside
  `InlineAiMenu` when the menu is open, and render the ghost hint in the same
  anchored widget when the caret is collapsed.
- Keep the menu mounted for collapsed carets: gate only the four selection
  actions on `selection`, not the whole portal.
- Add a controlled input value + `onSend(text)` prop; Enter/Send call
  `sendInline(text, text)` or a whole-file variant that pins only the path.
- Move the Ctrl+K listener to a capture-phase `window` listener that
  preventDefaults and stops propagation; keep the assistant-panel reveal and
  composer preset behavior only as a fallback for the non-editor contexts that
  still need it (decide during planning whether to keep the preset at all).
- Tests: capture-phase propagation regression; open with collapsed caret;
  whole-file vs selection pinning; Enter/Shift+Enter; Escape; repeat focus;
  no `chat.reset` / in-flight thread clobber.

## Left to builder

Exact component props, test names, focus-management details, and task order are
in the plan.
