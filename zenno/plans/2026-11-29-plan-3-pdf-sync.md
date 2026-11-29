# Plan 3 — PDF-to-source selection sync implementation plan

> Native execution only, one worktree, no subagents.

**Goal:** Selecting text in the compiled PDF highlights the corresponding LaTeX source lines automatically.
**Architecture:** Use the existing SyncTeX map's backward mappings in a debounced mouse-up handler; publish selection to a shared store consumed by editor-client.
**Tech Stack:** pdfjs-dist, Monaco, Next 16, vitest.
**Spec:** zenno/specs/2026-11-29-editor-ai-surfaces-design.md

## Global Constraints
- free-serverless-deploy; webpack+BLAKE3; TDD; focused vitest command from Plan 1.

## Review Focus
- No map / no match must be a no-op, not an error.
- Multi-page/multi-line selection must highlight all mapped ranges.

### Task 1: Backward sync utility
**Files:** apps/web/src/components/pdf/use-sync-backward.ts + test; shared compile.ts if map shape needs extension.
**Interfaces:** `linesForPdfSelection(map, page, text): Array<{ path, line }>`.
- [ ] Failing tests: known text maps to lines; unknown text returns []; whitespace normalization; page bounds.
- [ ] Implement using SyncTexMap backward entries.
- [ ] Commit `feat(pdf): backward SyncTeX lookup`.

### Task 2: Wire PDF selection and editor highlight
**Files:** pdf-viewer.tsx, pdf-pane.tsx, editor-client.tsx, a small selection store, tests.
- [ ] Failing tests: selecting text calls lookup after debounce; editor reveals and selects mapped range; no-map no-op.
- [ ] Implement text-layer selection listener + store; editor subscribes and uses existing revealRange.
- [ ] Commit `feat(pdf): highlight source on PDF text selection`.

### Task 3: Full gate.
