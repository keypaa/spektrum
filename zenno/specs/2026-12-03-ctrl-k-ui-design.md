# Ctrl+K UI restyle — design

Date: 2026-12-03. Status: proposed (owner decisions recorded). Branch: free-serverless-deploy.

## Intent and why

The owner compared the shipped Ctrl+K surface with Prism and wants the look to match:
grey "Press ctrl K to ask AI" text in the editor itself, and a vertical popup card with
large grey labels and icons. The current UI is a small horizontal bar with the hint
inside it; the owner explicitly said the current UI is not nice.

## Decisions (owner)

1. Ghost text: full-size Prism-style "Press ctrl K to ask AI" in grey, shown at the caret
   on **any empty line** when AI is enabled and no preview is showing.
2. Popup: Prism-style vertical card (mockup C) — one action per row, icon + 15px grey label,
   a separated "Edit with AI" row with an arrow, and the prompt row at the bottom.
3. The hint no longer appears inside the popup; it lives in the editor line.
4. No behavior changes: the four actions, prompt row, Enter/Shift+Enter, Escape, repeated
   Ctrl+K focus, whole-file vs selection pinning, and the existing AI thread all stay as shipped.

## Approaches considered

- Ghost text as a Monaco injected-text decoration (`after` with an inline class) on empty
  lines — chosen: true inline text on the caret baseline; recreated per model so Yjs rebinds
  cannot orphan it. A second content widget positioned at the caret was rejected: it can
  overlay characters and is harder to align with the text baseline.
- Ghost text only while the menu is open — rejected by the owner; idle empty lines must show it.
- Popup as the current bar with bigger type (mockup D) — rejected by the owner in favour of C.

## Implementation calls (builder follows these)

- Add the ghost decoration in `apps/web/src/editor/monaco-editor.tsx` using a
  `IEditorDecorationsCollection`; drive it from a new boolean prop (e.g.
  `showEmptyLineHint`) and the current model's empty-line state. Style the injected text
  with `text-editor-tertiary` via a CSS class in `apps/web/src/app/globals.css`.
- Keep the existing content-widget anchor for the popup; restyle
  `apps/web/src/editor/inline-ai-menu.tsx` into the vertical card and remove its hint span.
- Use existing icons where possible (`IconSparkle`, `IconChat`, `IconFile`,
  `IconArrowUp` from `@spektrum/ui/icons`); add a small `IconEye` for Proofread rather
  than introducing an icon library.
- Wire the new prop from `editor-client.tsx`; pass `aiEnabled` / preview gating already used
  for the popup. No new dependency, server route, store or schema change.

## Goals / non-goals

Goals: the two visual changes above; unit tests pinning the decoration and the card markup;
no regressions to Ctrl+K behavior, compile, export, auth or realtime.
Non-goals: new vendor; mobile layout; changing prompt semantics; Ctrl+F/Ctrl+S; pixel-perfect
Prism replication beyond the chosen copy, layout and colour family.

## Left to builder

Exact prop name, test names, class names, task order and commit messages are in the plan.
