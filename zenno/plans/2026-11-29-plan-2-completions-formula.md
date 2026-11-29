# Plan 2 — LaTeX completions and formula preview implementation plan

> **For agentic workers:** use superpowers:executing-plans natively. No subagents. Own worktree only.

**Goal:** Curated + project-derived LaTeX completions in Monaco, and a KaTeX preview card when the cursor is in a math block.
**Architecture:** One Monaco completion provider registered with the existing language setup; one React/KaTeX overlay driven by editor cursor events.
**Tech Stack:** Monaco 0.57, katex (already installed), React 19, vitest.
**Spec:** zenno/specs/2026-11-29-editor-ai-surfaces-design.md

## Global Constraints
- free-serverless-deploy only; webpack + BLAKE3 stub; TDD; own worktree.
- Focused vitest command as in Plan 1.

## Review Focus
- Completion provider must be idempotent and must not leak labels across projects.
- Formula preview must not appear for plain text or while Yjs is rebinding.

### Task 1: Completion provider
**Files:** apps/web/src/editor/latex-completions.ts + test; languages/index.ts.
**Interfaces:** Produces `registerLatexCompletions(m, getProjectDocuments)` with `dispose()`.
- [ ] Failing tests: curated commands present (`\section`, `\frac`, `TM_SELECTED_TEXT` snippet); project labels/macros included; provider registered once.
- [ ] Implement provider with `registerCompletionItemProvider("latex", …)` and snippet insertion; wire in registerLanguages.
- [ ] Run tests, typecheck, lint, commit `feat(editor): LaTeX completion provider`.

### Task 2: Formula preview
**Files:** apps/web/src/components/editor/formula-preview.tsx + test; editor-client.tsx.
**Interfaces:** Produces `FormulaPreview({ source, onClose })`, `mathAtCursor(text, offset)`.
- [ ] Failing tests: extracts `\[...\]` and `$...$`; ignores plain text; close button hides; refreshes on cursor move.
- [ ] Implement KaTeX render (already dependency) with error fallback; mount from editor cursor event with debounce.
- [ ] Run tests, typecheck, lint, commit `feat(editor): floating formula preview`.

### Task 3: Full gate — full tests/typecheck/lint/build; no deploy.
