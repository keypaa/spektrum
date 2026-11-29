# Plan 4 — Contributor chat implementation plan

> Native execution only, one worktree, no subagents.

**Goal:** A project-scoped team chat for registered members, visible only when there are ≥2 contributors.
**Architecture:** New `project_messages` table; REST routes guarded by project membership; sidebar Chats tab gets a "Team" section beside AI threads.
**Tech Stack:** Drizzle, Next 16, React 19, vitest.
**Spec:** zenno/specs/2026-11-29-editor-ai-surfaces-design.md

## Global Constraints
- free-serverless-deploy; own worktree; webpack+BLAKE3; TDD; focused vitest command.
- Guests cannot post; link holders get 403 on team-chat routes.

## Review Focus
- Membership check on every read/write; project id from the verified access, never body.
- Hiding the tab must still allow direct URL access to be denied for solo projects.

### Task 1: Schema and routes
**Files:** collab-schema.ts + migration; apps/web/src/app/api/projects/[projectId]/messages/route.ts + tests.
**Interfaces:** `POST { body }`, `GET { before?, limit? }` returning `{ messages }`.
- [ ] Failing tests: member posts; guest 403; solo project member count check; pagination.
- [ ] Implement table + routes with requireProjectAccess(membership) (not viewer-only link).
- [ ] Commit `feat(chat): team message storage and API`.

### Task 2: UI
**Files:** sidebar/chat-list.tsx, editor-client.tsx, new team-chat.tsx + tests.
- [ ] Failing tests: Team section hidden when <2 members; member sees messages and can post; guest sees no composer.
- [ ] Implement polling or on-open fetch; post on Enter; show name/colour.
- [ ] Commit `feat(chat): contributor chat UI`.

### Task 3: Full gate.
