# Ctrl+K Inline AI Prompt Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Ctrl+K work in every focus context and open a Prism-style inline prompt at the cursor that sends to the existing AI thread.

**Architecture:** A capture-phase `window` key handler beats Monaco's chord-prefix `stopPropagation`. The existing Monaco content widget stays the single anchor for a React overlay; `InlineAiMenu` gains an editable prompt row, and the shell sends through the existing `ChatController.send` with either a pinned selection or the whole active file. No new thread store, no new vendor.

**Tech Stack:** Next 16, React 19, Monaco 0.57, vitest, Drizzle (untouched), webpack build with BLAKE3 stub.

**Spec:** `zenno/specs/2026-12-01-ctrl-k-inline-ai-design.md`

## Global Constraints

- Work only on `free-serverless-deploy`; never merge to `main`; keep the existing `collab-sharing` worktree intact.
- One worktree for this plan; one native subagent implements it; no sub-subagents. Subagent may ask the controller, who relays to the owner.
- TDD: write the failing test, watch it fail, implement, watch it pass, commit per task.
- Webpack build + BLAKE3 stub; no Turbopack. Do not change auth, realtime, compile, export or DB paths.
- Focused vitest command: `DATABASE_URL=postgres://spektrum:spektrum@localhost:5432/spektrum_unit REDIS_URL=redis://localhost:6379 S3_ENDPOINT=http://localhost:8333 pnpm exec vitest run <path>`.
- Exact inline hint copy: `Press Ctrl K to ask AI`. Exact send level: `"Medium"`.
- Ctrl+F / Ctrl+S bubble-phase weakness is out of scope; record as a follow-up only.

## Review Focus

- Focus in Monaco: Ctrl+K must fire despite Monaco stopping propagation (test: Task 1, stopPropagation on body).
- Collapsed caret: menu still opens and the prompt pins the whole active file (test: Task 4, no-selection send).
- Non-empty selection: prompt pins that path + inclusive line range; a late selection from another file is never used (test: Task 4, selection send).
- In-flight stream / existing thread: Ctrl+K and inline sends never call `chat.reset` or drop messages (test: Task 4, no-reset assertion).
- Escape and repeated Ctrl+K: dismiss returns focus to Monaco; repeat focuses/selects the inline input instead of clearing it (test: Task 4, focus assertions).

---

### Task 1: Capture-phase Ctrl+K key handling

**Files:**
- Modify: `apps/web/src/app/(app)/u/[projectId]/editor-client.tsx:1052-1067`
- Test: `apps/web/src/app/(app)/u/[projectId]/editor-client.test.tsx`

**Interfaces:**
- Consumes: existing `CTRL_K_PROMPT`, `state.composerProps` test harness, `renderShell()`.
- Produces: `Ctrl+K` event reaches the shell even when Monaco stops propagation; no signature changes.

- [ ] **Step 1: Write the failing test**

In `editor-client.test.tsx`, add a test named `"Ctrl+K survives a stopPropagation listener between the editor and window"`. Render `renderShell()`, await `screen.findByTestId("monaco-editor")`, attach a `keydown` listener to `document.body` that calls `event.stopPropagation()`, dispatch `fireEvent.keyDown(screen.getByTestId("monaco-editor"), { key: "k", ctrlKey: true, bubbles: true })`, then `await waitFor(() => expect(state.composerProps?.presetPrompt).toMatchObject({ text: CTRL_K_PROMPT }))`.

- [ ] **Step 2: Run the test and verify it fails**

Run the focused vitest command with the test file path. Expected: FAIL — current listener is bubble-phase on `window` and never fires.

- [ ] **Step 3: Register the listener in capture phase**

In the Ctrl+K `useEffect`, replace `window.addEventListener("keydown", onKeyDown)` with `window.addEventListener("keydown", onKeyDown, true)` (and the matching removal with `true`). In `onKeyDown`, after `preventDefault()`, call `e.stopPropagation()`. Leave the rest of the handler (assistant panel reveal, `setComposerPreset`) unchanged for now.

- [ ] **Step 4: Run the test and verify it passes**

Run the same focused command. Expected: PASS, and the existing `"Ctrl+K focuses composer with preset prompt"` test still passes.

- [ ] **Step 5: Commit**

`git add 'apps/web/src/app/(app)/u/[projectId]/editor-client.tsx' 'apps/web/src/app/(app)/u/[projectId]/editor-client.test.tsx' && git commit -m "fix(editor): handle Ctrl+K in capture phase before Monaco"`

### Task 2: Anchor the inline widget at a collapsed caret when open

**Files:**
- Modify: `apps/web/src/editor/monaco-editor.tsx:41-63,161-205`
- Test: `apps/web/src/editor/monaco-editor.test.tsx`

**Interfaces:**
- Consumes: existing `onInlineMenuAnchor`, `inlinePositionRef`, mocked `state.cursorHandler` / `state.selectionHandler`.
- Produces: new optional prop `inlineMenuOpen?: boolean` (default `false`). When `true` and the selection is empty, the widget anchors at the last reported cursor position and `onInlineMenuAnchor` receives its DOM node; when `false`, an empty selection hides it exactly as today.

- [ ] **Step 1: Write the failing tests**

In `monaco-editor.test.tsx`, add:
1. `"anchors the inline menu at the caret when opened with an empty selection"`: render with `inlineMenuOpen` true; via `act` fire `state.cursorHandler!({ position: { lineNumber: 3, column: 5 } })` then `state.selectionHandler!({ selection: { isEmpty: () => true } })`; expect the registered widget's `getPosition()` to match `{ position: { lineNumber: 3, column: 5 } }` and `onInlineMenuAnchor` to have been called last with the widget DOM node.
2. `"hides the empty-selection anchor when the inline menu is closed"`: rerender the same component with `inlineMenuOpen={false}`, fire the same empty-selection event, expect `getPosition()` to be `null` and `onInlineMenuAnchor` last called with `null`.

- [ ] **Step 2: Run the tests and verify they fail**

Run the focused vitest command for `apps/web/src/editor/monaco-editor.test.tsx`. Expected: FAIL — the prop does not exist and the empty-selection branch always hides the anchor.

- [ ] **Step 3: Implement the prop and caret anchoring**

Add `inlineMenuOpen?: boolean` to `MonacoEditorProps` and destructure it with default `false`. Keep a `lastCursorPositionRef` updated from `onDidChangeCursorPosition` alongside the existing formula-preview callback. Keep an `inlineMenuOpenRef` mirroring the prop. In the `selection.isEmpty()` branch of `onDidChangeCursorSelection`: if `inlineMenuOpenRef.current && lastCursorPositionRef.current`, set `inlinePositionRef.current` to that position, set `inlineAnchorNode.style.display = ""`, call `layoutContentWidget` and `onInlineMenuAnchor(node)`; otherwise keep the existing hide path. Add a small `useEffect` on `inlineMenuOpen` that, when it turns true with an empty selection, reuses the same show logic from `editorRef.current?.getPosition()` (so Ctrl+K works without a fresh cursor event).

- [ ] **Step 4: Run the tests and verify they pass**

Run the focused command again. Expected: PASS, including all existing anchor tests.

- [ ] **Step 5: Commit**

`git add apps/web/src/editor/monaco-editor.tsx apps/web/src/editor/monaco-editor.test.tsx && git commit -m "feat(editor): anchor inline menu at collapsed caret when open"`

### Task 3: Inline prompt row in InlineAiMenu

**Files:**
- Modify: `apps/web/src/editor/inline-ai-menu.tsx`
- Test: `apps/web/src/editor/inline-ai-menu.test.tsx`

**Interfaces:**
- Consumes: existing `INLINE_MENU_ITEMS`, `LineSelection`, four action callbacks.
- Produces: added props `prompt: string`, `onPromptChange(value: string): void`, `onSend(text: string): void`, `onClose(): void`, `inputRef?: React.RefObject<HTMLTextAreaElement | null>`. Renders `<textarea aria-label="Ask AI inline" data-testid="inline-ai-prompt">` and `<button aria-label="Send inline prompt">`. Renders `<span data-testid="inline-ai-hint">Press Ctrl K to ask AI</span>` only when `selection === null`.

- [ ] **Step 1: Write the failing tests**

In `inline-ai-menu.test.tsx`, add tests:
1. `"renders the inline prompt row and the collapsed-caret hint"`: with `selection = null`, expect `screen.getByTestId("inline-ai-prompt")`, `screen.getByTestId("inline-ai-hint")` with text `Press Ctrl K to ask AI`, and all four menuitems disabled. With a non-null selection, expect no hint and all four enabled.
2. `"Enter sends the trimmed prompt; Shift+Enter does not"`: render with `prompt = "  fix this  "`; `fireEvent.keyDown(input, { key: "Enter", shiftKey: true })` → `onSend` not called; `fireEvent.keyDown(input, { key: "Enter" })` → `onSend` called once with `"fix this"`. Also click `Send inline prompt` and assert a second call with the trimmed text.
3. `"empty prompt cannot be sent and Escape closes"`: with `prompt = ""`, Send button is disabled and Enter does not call `onSend`; `fireEvent.keyDown(input, { key: "Escape" })` calls `onClose`.

Update the two existing tests to pass the new required props via a shared `actions()` helper (add `prompt: ""`, `onPromptChange: vi.fn()`, `onSend: vi.fn()`, `onClose: vi.fn()`).

- [ ] **Step 2: Run the tests and verify they fail**

Run the focused vitest command for `apps/web/src/editor/inline-ai-menu.test.tsx`. Expected: FAIL — the new props/elements do not exist.

- [ ] **Step 3: Implement the prompt row**

Add the five props to `InlineAiMenuProps`. Replace the static `<kbd>Ctrl K</kbd>` badge with the prompt row: a one-row `<textarea>` bound to `prompt` / `onPromptChange`, attached to `inputRef`, with an `onKeyDown` that calls `onSend(prompt.trim())` on Enter when not shifted and non-empty, and `onClose()` on Escape. Add the Send button (`aria-label="Send inline prompt"`, disabled when `prompt.trim() === ""`) calling `onSend(prompt.trim())`. Render the hint span when `selection === null`. Keep the four existing buttons and their disabled logic unchanged.

- [ ] **Step 4: Run the tests and verify they pass**

Run the focused command. Expected: PASS, including the original menu tests.

- [ ] **Step 5: Commit**

`git add apps/web/src/editor/inline-ai-menu.tsx apps/web/src/editor/inline-ai-menu.test.tsx && git commit -m "feat(ai): inline prompt row with send and hint"`

### Task 4: Wire the shell: open, send, focus and close

**Files:**
- Modify: `apps/web/src/app/(app)/u/[projectId]/editor-client.tsx` (Ctrl+K effect, portal block at 1889, `closeInlineMenu` / `sendInline` at 1364-1384)
- Test: `apps/web/src/app/(app)/u/[projectId]/editor-client.test.tsx`

**Interfaces:**
- Consumes: `InlineAiMenu` props from Task 3, `inlineMenuOpen` prop from Task 2, `chat.send(text, thinking, pinnedPaths, displayText?, selection?, images?, options?)`, `MonacoEditorHandle.focus()`.
- Produces: Ctrl+K opens/focuses the inline menu; `onSend` uses `sendInline(text, text)` for a selection or `chat.send(text, "Medium", [activePath], text, undefined)` for a whole file. `closeInlineMenu` also closes the menu state and clears the prompt.

- [ ] **Step 1: Write the failing tests**

In `editor-client.test.tsx`, replace `"Ctrl+K focuses composer with preset prompt"` with these tests, all dispatching the key from `screen.getByTestId("monaco-editor")` through a `document.body` `stopPropagation` listener:
1. `"Ctrl+K opens the inline menu with a prompt row when the caret is collapsed"`: expect `screen.getByTestId("inline-ai-menu")`, `screen.getByTestId("inline-ai-hint")`, and that the inline textarea is `document.activeElement`; expect `chat.reset` not called.
2. `"inline prompt with no selection pins the whole active file"`: type `"rewrite this line"` into `screen.getByTestId("inline-ai-prompt")`, press Enter; expect `chat.send` called with `"rewrite this line", "Medium", ["main.tex"], "rewrite this line", undefined`; expect the menu to be gone.
3. `"inline prompt with a selection pins the path and range"`: call `selectLines(4, 9)`, type `"shorten"`, press Enter; expect `chat.send` fifth argument to match `{ path: "main.tex", startLine: 4, endLine: 9 }`.
4. `"repeated Ctrl+K focuses and selects the inline prompt"`: open, blur the textarea, dispatch Ctrl+K again; expect `document.activeElement === input`, `input.selectionStart === 0`, `input.selectionEnd === input.value.length`.
5. `"Escape closes the inline menu and returns focus to Monaco"`: open, `fireEvent.keyDown(window, { key: "Escape" })`; expect the menu removed and the mock editor handle's `focus` called.
Also add `focus: vi.fn()` to the mocked `useImperativeHandle` object so test 5 can assert it.

- [ ] **Step 2: Run the tests and verify they fail**

Run the focused vitest command for `editor-client.test.tsx`. Expected: FAIL — state/props do not exist yet.

- [ ] **Step 3: Implement the shell state and handlers**

Add `const [inlineMenuOpen, setInlineMenuOpen] = useState(false)`, `const [inlinePrompt, setInlinePrompt] = useState("")` and `const inlineInputRef = useRef<HTMLTextAreaElement>(null)`. In the capture-phase Ctrl+K handler: keep `preventDefault`/`stopPropagation`, keep the assistant-panel reveal, and replace `setComposerPreset(...)` with: if `inlineMenuOpen` is already true, focus/select `inlineInputRef.current`; otherwise `setInlineMenuOpen(true)`. Remove the `composerPreset` state and stop passing `presetPrompt` to `Composer` (leave `Composer`'s own `presetPrompt` prop and its unit test untouched). Add a capture-phase Escape handler that, when `inlineMenuOpen`, closes it, clears the prompt, and calls `editorRef.current?.focus()`. Extend `closeInlineMenu` to `setInlineAnchorNode(null); setInlineMenuOpen(false); setInlinePrompt("")`. Add `const sendInlinePrompt = (text: string): void => { const target = activeSelection(); if (target) sendInline(text, text); else if (activePathRef.current) chat.send(text, "Medium", [activePathRef.current], text, undefined); closeInlineMenu(); }`. Change the inline portal condition from `inlineAnchorNode && selection && aiEnabled && !preview` to `inlineAnchorNode && aiEnabled && !preview`, pass the Task 3 props (`prompt`, `onPromptChange`, `onSend={sendInlinePrompt}`, `onClose={closeInlineMenu}`, `inputRef={inlineInputRef}`) plus the existing four actions, and pass `inlineMenuOpen={inlineMenuOpen}` to `MonacoEditor`. Add an effect that focuses/selects `inlineInputRef.current` when the menu opens and the anchor exists.

- [ ] **Step 4: Run the tests and verify they pass**

Run the focused command. Expected: PASS, including the existing inline-action tests (`Proofread and Edit with AI send preset prompts with the selection`).

- [ ] **Step 5: Commit**

`git add 'apps/web/src/app/(app)/u/[projectId]/editor-client.tsx' 'apps/web/src/app/(app)/u/[projectId]/editor-client.test.tsx' && git commit -m "feat(ai): Ctrl+K opens inline prompt and sends to the existing thread"`

### Task 5: Full gate

**Files:** none (verification only).

- [ ] **Step 1: Run the full gate**

Run, in order: `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build`. Use the same pinned env vars for the test command. Report exact counts and any failures; do not deploy.

- [ ] **Step 2: Report**

Report the test file / test counts, typecheck, lint and build results, and the commits produced. Flag any known flaky test separately and re-run it in isolation before claiming green.
