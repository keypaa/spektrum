# Plan 5 — Loading screens and deferred verification implementation plan

> Native execution only, one worktree, no subagents.

**Goal:** Add loading skeletons to the editor/dashboard and pin three deferred behaviours with tests: shared-file visibility, pasted images are not documents, and email-invite signup.
**Architecture:** Route-level `loading.tsx` boundaries plus integration tests.
**Tech Stack:** Next 16, vitest, existing DB test harness.
**Spec:** zenno/specs/2026-11-29-editor-ai-surfaces-design.md

## Global Constraints
- free-serverless-deploy; own worktree; webpack+BLAKE3; TDD; focused vitest command.
- Read Next 16 docs in apps/web/node_modules/next/dist/docs before adding loading.tsx.

## Review Focus
- Skeletons must not break the existing layout measurements.
- Tests must assert absence of document rows, not just mocked calls.

### Task 1: Loading boundaries
**Files:** apps/web/src/app/(app)/loading.tsx, apps/web/src/app/(app)/u/[projectId]/loading.tsx, tests.
- [ ] Failing test (render skeleton) then implement using existing token classes; commit `feat(ui): loading skeletons`.

### Task 2: Verification tests
**Files:** apps/web/src/app/api/projects/[projectId]/documents/route.test.ts, composer image-paste.test.tsx, join/[token]/page.test.tsx.
- [ ] Failing tests: shared file visible to member/link guest; pasted image creates no documents row; invitee signs up with bound email then joins.
- [ ] Implement only what is needed to make them pass (likely no production changes); commit `test: pin shared files, image isolation and invite signup`.

### Task 3: Full gate.
