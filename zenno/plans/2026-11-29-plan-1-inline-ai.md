# Plan 1 — Inline AI surfaces implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:executing-plans natively. No subagents. Work only in your assigned worktree/branch.

**Goal:** Add an inline editor AI menu with Proofread, Comment, Move to file, Edit with AI, and Ctrl+K focusing the existing composer with a preset prompt.
**Architecture:** A Monaco content widget plus a React overlay renders at the cursor; all AI text actions reuse the existing ChatController; comments persist in a new table.
**Tech Stack:** Next 16, Monaco 0.57, React 19, Drizzle, vitest.
**Spec:** zenno/specs/2026-11-29-editor-ai-surfaces-design.md

## Global Constraints
- Branch free-serverless-deploy; never main; one worktree per plan.
- Webpack build + BLAKE3 stub; no Turbopack. TDD; commit after each task.
- Focused vitest command: `DATABASE_URL=postgres://spektrum:spektrum@localhost:5432/spektrum_unit REDIS_URL=redis://localhost:6379 S3_ENDPOINT=http://localhost:8333 pnpm exec vitest run <path>`.
- Do not change auth, realtime, compile or export paths.

## Review Focus
- Selection preserved across Yjs rebinds; Comment requires selected text; Move to file cannot overwrite an existing path.
- Ctrl+K does not clear an in-flight composer thread.

### Task 1: Comment table and API
**Files:** packages/db/src/collab-schema.ts, zenno migration, apps/web/src/app/api/projects/[projectId]/comments/route.ts, tests.
**Interfaces:** Produces `createComment`, `listComments`; body `{ path, startLine, endLine, quote, body }`.
- [ ] Write failing DB+route tests (list empty; create with selection; reject empty body). Run, expect fail.
- [ ] Add `project_comments` (id, projectId, userId, path, startLine, endLine, quote, body, resolvedAt, createdAt) + migration; implement GET/POST guarded by requireProjectAccess(editor).
- [ ] Run tests, typecheck, lint, commit `feat(ai): project comment storage`.

### Task 2: Inline menu widget
**Files:** apps/web/src/editor/inline-ai-menu.tsx + test; editor-client.tsx wire-up.
**Interfaces:** Consumes ChatController.send and comment API. Produces `InlineAiMenu({ onProofread, onComment, onMoveTo, onEdit })`.
- [ ] Failing tests: menu has exactly 4 items; each disabled without selection; Ctrl+K focuses composer with preset prompt.
- [ ] Implement Monaco content widget + overlay; Proofread/Edit call chat.send with a preset prompt and selection; Comment posts to API and renders in info panel Comments; Move to file prompts for target path via a small dialog and applies diff through existing acceptDiff path.
- [ ] Run tests, typecheck, lint, commit `feat(ai): inline editor command menu`.

### Task 3: Full gate
- [ ] Run full pnpm test/typecheck/lint/build; report counts; no deploy.
