# Ctrl+K UI Restyle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show Prism-style grey "Press ctrl K to ask AI" text on empty editor lines and restyle the Ctrl+K popup as a vertical card with icons and large grey labels.

**Architecture:** A Monaco injected-text decoration renders the hint inline on empty lines; the existing content-widget anchor still hosts the React overlay, now restyled as a vertical card. No behavior, AI-thread, auth, realtime or server changes.

**Tech Stack:** Next 16, React 19, Monaco 0.57, existing `@spektrum/ui/icons`, vitest, webpack build with BLAKE3 stub.

**Spec:** `zenno/specs/2026-12-03-ctrl-k-ui-design.md`

## Global Constraints

- Work only on `free-serverless-deploy`; never merge to `main`; keep existing worktrees intact.
- One worktree; one native subagent implements the whole plan; no sub-subagents. Subagent may ask the controller, who relays to the owner.
- TDD: write the failing test, prove it fails, implement, prove it passes, commit per task.
- Webpack build + BLAKE3 stub; no Turbopack. Do not change auth, realtime, compile, export or DB paths.
- Exact hint copy: `Press ctrl K to ask AI`. Exact injected-text class: `spektrum-ghost-hint`.
- Focused vitest command: `DATABASE_URL=postgres://spektrum:spektrum@localhost:5432/spektrum_unit REDIS_URL=redis://localhost:6379 S3_ENDPOINT=http://localhost:8333 pnpm exec vitest run <path>`.
- No new dependency; no new icon library; Ctrl+F / Ctrl+S remain out of scope.

## Review Focus

- Empty line with AI enabled: grey hint appears at the caret (Task 2, decoration `after.content`).
- Non-empty line or AI disabled / binary preview: no hint (Tasks 2 and 4, clear/prop assertions).
- Model swap / Yjs rebind: hint follows the new model's empty-line state (Task 2, path-change test).
- Popup no longer contains the hint; the four actions, icons and prompt row remain usable (Task 3, menu markup and existing action tests).
- Sending behavior unchanged: Enter/Send, Escape, repeated Ctrl+K, selection vs whole-file pinning (Task 4, existing editor-client behavior tests stay green).

---

### Task 1: Add the eye icon

**Files:**
- Modify: `packages/ui/src/icons/index.tsx`
- Test: `packages/ui/src/icons/icons.test.tsx`

**Interfaces:**
- Consumes: existing `IconProps` pattern.
- Produces: `IconEye(props: IconProps): ReactElement`.

- [ ] **Step 1: Write the failing test**

In `icons.test.tsx`, add a test asserting `IconEye` renders an SVG with an eye-like path (e.g. `getByRole("img")` or an `svg` query, matching the file's existing icon-test style).

- [ ] **Step 2: Run the test and verify it fails**

Run the focused vitest command for `packages/ui/src/icons/icons.test.tsx`. Expected: FAIL — `IconEye` is not exported.

- [ ] **Step 3: Implement `IconEye`**

Add `export function IconEye({ size, className, ...rest }: IconProps)` next to the other icons, following the existing SVG path style (an ellipse eye with a centred pupil). No new dependency.

- [ ] **Step 4: Run the test and verify it passes**

Run the same command. Expected: PASS.

- [ ] **Step 5: Commit**

`git add packages/ui/src/icons/index.tsx packages/ui/src/icons/icons.test.tsx && git commit -m "feat(ui): add eye icon for inline menu"`

### Task 2: Grey ghost text on empty lines

**Files:**
- Modify: `apps/web/src/editor/monaco-editor.tsx:41-63,118-205`
- Modify: `apps/web/src/app/globals.css`
- Test: `apps/web/src/editor/monaco-editor.test.tsx`

**Interfaces:**
- Consumes: mocked `state.cursorHandler`, `state.model`, `state.editor`; an added `createDecorationsCollection` mock returning `{ set: vi.fn(), clear: vi.fn() }`; add `getLineContent: vi.fn(() => "")` to the mocked model.
- Produces: new optional prop `showEmptyLineHint?: boolean` (default `false`). When true and the caret's line is empty, set one decoration with `after: { content: "Press ctrl K to ask AI", inlineClassName: "spektrum-ghost-hint" }`; otherwise clear. APPLY GLOBALLY.

- [ ] **Step 1: Write the failing tests**

In `monaco-editor.test.tsx`, add:
1. `"shows the grey Ctrl+K hint on an empty line when enabled"`: render with `showEmptyLineHint`, fire `state.cursorHandler!({ position: { lineNumber: 2, column: 1 } })`, set `state.model!.getLineContent` to return `""`, then act; expect the decoration collection's `set` last call to contain `after.content === "Press ctrl K to ask AI"` and `after.inlineClassName === "spektrum-ghost-hint"`, with a range on line 2.
2. `"hides the hint on a non-empty line and when disabled"`: make `getLineContent` return `"\\documentclass"` and expect `clear` called; rerender with `showEmptyLineHint={false}` and expect `clear` called again.
3. `"clears the hint across a model swap"`: with the hint visible, rerender with a different `path`, expect `clear` called (decorations auto-clear on model change; the shell re-applies on the next cursor event).

- [ ] **Step 2: Run the tests and verify they fail**

Run the focused vitest command for `apps/web/src/editor/monaco-editor.test.tsx`. Expected: FAIL — prop and decoration collection do not exist.

- [ ] **Step 3: Implement the decoration**

Add `showEmptyLineHint?: boolean` to `MonacoEditorProps` and destructure with default `false`. Create one `IEditorDecorationsCollection` via `editor.createDecorationsCollection()` when the editor is created and store it in a ref. Add a module-level constant `GHOST_HINT = "Press ctrl K to ask AI"`. Define an update callback that reads `editor.getPosition()`, uses `model.getLineContent(lineNumber).trim() === ""`, and calls `collection.set([...])` with a plain object range on that line and the exact `after` options, or `collection.clear()`. Call it on cursor-position changes, model-content changes, after a model/path swap, and in a `useEffect` on `showEmptyLineHint`. Add `.spektrum-ghost-hint { color: var(--text-editor-tertiary); }` to `apps/web/src/app/globals.css`.

- [ ] **Step 4: Run the tests and verify they pass**

Run the focused command. Expected: PASS, including all existing monaco-editor tests (10/10 before this task).

- [ ] **Step 5: Commit**

`git add apps/web/src/editor/monaco-editor.tsx apps/web/src/editor/monaco-editor.test.tsx apps/web/src/app/globals.css && git commit -m "feat(editor): show grey Ctrl+K hint on empty lines"`

### Task 3: Vertical popup card

**Files:**
- Modify: `apps/web/src/editor/inline-ai-menu.tsx`
- Test: `apps/web/src/editor/inline-ai-menu.test.tsx`

**Interfaces:**
- Consumes: `IconEye` (Task 1), existing `IconChat`, `IconFile`, `IconSparkle`, `IconArrowUp` from `@spektrum/ui/icons`; unchanged props `selection`, four action callbacks, `prompt`, `onPromptChange`, `onSend`, `onClose`, `inputRef`.
- Produces: same props and behavior; the hint span `data-testid="inline-ai-hint"` is REMOVED from this component.

- [ ] **Step 1: Write the failing tests**

In `inline-ai-menu.test.tsx`:
1. Update `"menu has exactly 4 items"` to assert each menuitem contains one `svg` icon and the labels stay in order `["Proofread", "Comment", "Move to file", "Edit with AI"]`, and that clicking each still fires its callback.
2. Add `"popup has no embedded hint and uses a vertical card"`: with a non-null selection, expect `screen.queryByTestId("inline-ai-hint")` to be null and the menu container to have a vertical flex class (`flex-col`).
3. Add `"Edit with AI row has a separate arrow affordance"`: the Edit with AI menuitem contains an `IconArrowUp` svg in addition to its label icon.

- [ ] **Step 2: Run the tests and verify they fail**

Run the focused vitest command for `apps/web/src/editor/inline-ai-menu.test.tsx`. Expected: FAIL — icons/card markup absent and hint still present.

- [ ] **Step 3: Restyle the menu**

Replace the single horizontal row with a vertical card: outer `flex flex-col` with `w-72` (or equivalent fixed width), rounded border `var(--border-modal)`, `bg-bg-sidepanel`, padding and shadow. Render each of the four buttons as a full-width row with `flex items-center gap-3 px-3 py-2 text-[15px] text-text-editor-secondary`, an icon slot (Proofread `IconEye`, Comment `IconChat`, Move to file `IconFile`, Edit with AI `IconSparkle`), and keep disabled logic and handlers. Put a top border + spacing before the Edit with AI row and add `IconArrowUp` at its right. Keep the textarea + Send button at the bottom inside the card. Delete the hint span entirely. Keep Enter/Shift+Enter/Escape/IME logic unchanged.

- [ ] **Step 4: Run the tests and verify they pass**

Run the focused command. Expected: PASS, including the prompt-row and IME tests from the previous plan.

- [ ] **Step 5: Commit**

`git add apps/web/src/editor/inline-ai-menu.tsx apps/web/src/editor/inline-ai-menu.test.tsx && git commit -m "feat(ai): restyle inline menu as Prism vertical card"`

### Task 4: Wire the hint flag from the shell

**Files:**
- Modify: `apps/web/src/app/(app)/u/[projectId]/editor-client.tsx` (MonacoEditor props near 1880)
- Test: `apps/web/src/app/(app)/u/[projectId]/editor-client.test.tsx`

**Interfaces:**
- Consumes: `showEmptyLineHint` from Task 2; existing `aiEnabled`, `preview`, `state.monacoProps` test harness.
- Produces: no new props; the shell no longer expects a hint inside `InlineAiMenu`.

- [ ] **Step 1: Write the failing tests**

In `editor-client.test.tsx`:
1. Change `"Ctrl+K opens the inline menu with a prompt row when the caret is collapsed"`: remove the `inline-ai-hint` assertion and instead expect `state.monacoProps?.showEmptyLineHint` to be `true`.
2. Add `"empty-line hint is disabled without AI"`: `renderShell({ aiEnabled: false })`, expect `state.monacoProps?.showEmptyLineHint` to be `false`.
3. Add `"inline menu no longer renders the hint"`: after Ctrl+K, expect `screen.queryByTestId("inline-ai-hint")` to be null.

- [ ] **Step 2: Run the tests and verify they fail**

Run the focused vitest command for `editor-client.test.tsx`. Expected: FAIL — the prop is not passed and the old hint assertion is stale.

- [ ] **Step 3: Wire the flag**

Pass `showEmptyLineHint={aiEnabled && !preview}` to `MonacoEditor` in the editor surface. Do not change any other logic; keep the portal condition, send paths and focus handling intact.

- [ ] **Step 4: Run the tests and verify they pass**

Run the focused command. Expected: PASS — all existing inline-prompt, send, Escape and selection tests remain green.

- [ ] **Step 5: Commit**

`git add 'apps/web/src/app/(app)/u/[projectId]/editor-client.tsx' 'apps/web/src/app/(app)/u/[projectId]/editor-client.test.tsx' && git commit -m "feat(editor): enable empty-line hint from the editor shell"`

### Task 5: Full gate

**Files:** none (verification only).

- [ ] **Step 1: Run the full gate**

Run `pnpm test` (pinned env), `pnpm typecheck`, `pnpm lint`, `pnpm build`. Report exact counts and failures; do not deploy.

- [ ] **Step 2: Report**

Report test counts, typecheck/lint/build results, commits produced, and any remaining questions. Flag known flaky tests separately and re-run them in isolation before claiming green.
