# Port hosting-neutral features from `free-serverless-deploy` to `main`

Worktree: `/home/keypaa/Work/spektrum-port` (branch `port-neutral-features`, cut from `main`).
Source of truth for features: branch `free-serverless-deploy` (read it with
`git show free-serverless-deploy:<path>` and `git diff main free-serverless-deploy -- <path>`).
Never check out that branch; never touch `/home/keypaa/Work/spektrum`.

## Goal

Bring the product features over, and nothing that exists only to host the app on Vercel/R2/B2/Upstash.
`main` keeps its Docker/TeX Live compile worker and its filesystem/S3 storage path.

## Hard rules

1. **Do not port** (host-specific): `vercel.json`, `apps/web/next.config.ts` changes (CSP, webpack, stubs),
   `apps/web/scripts/copy-pdf-worker.*`, `apps/web/src/lib/compile/{wasm-*,blake3-stub,y-monaco-server-stub}`,
   `apps/web/src/lib/serverless-config*`, `apps/web/src/lib/upload/*`, `apps/web/src/app/api/uploads/*`,
   `render-artifacts/sign`, `render/[revision]/synctex/url`, `renders/route.ts`, `lib/render-commit*`,
   `packages/shared/src/rate-limit-rest*`, `packages/shared/src/ai/images.ts` (R2 `ChatImageRef`),
   `packages/storage` presign changes, `app/api/realtime/*`, `lib/fake-realtime-server.ts`,
   `docs/serverless-*.md`, `@siglum/engine`, `@vercel/functions`, `build --webpack`, Upstash/Redis REST env vars,
   free-tier quota guards. `main`'s versions of `compile-client`, `render-client`, `compile/route.ts`,
   `upload/route.ts`, `import/route.ts`, `document-client`, `image-attachments` stay as they are on `main`
   unless a neutral hunk is needed (then add only that hunk by hand).
2. **Mixed files** (neutral and host-specific hunks in one file): do not copy the file. Run
   `git diff main free-serverless-deploy -- <file>`, then apply only the neutral hunks by hand.
   Known mixed files: `editor-client.tsx`, `composer/*`, `chat/route.ts`, `proxy.ts`, `packages/shared/src/env.ts`,
   `packages/shared/src/compile.ts`, `packages/shared/src/rate-limit.ts`, `documents.ts`, `render-store.ts`, `.env.example`.
3. Dependencies: allowed to add `yjs`-family packages only if a ported file imports them. Collaboration transport is
   out of scope (no realtime route, no Yjs client hook): keep the collaboration flag off.
4. Migrations: keep `main`'s numbering. Port schema in one step (Stage 0) by regenerating or copying
   `0005`-`0007` verbatim with their snapshots and `_journal.json`; do not edit applied migrations.
5. Every stage ends green and committed. Commands (run from the worktree root):
   `pnpm install`, `pnpm -r exec tsc --noEmit`, `pnpm lint`, `pnpm vitest run <changed test files>`.
   Port each feature's `*.test.ts(x)` together with its source. Drop tests that only cover host-specific code.
6. Commit per stage with a Conventional Commit message. Do not push. Do not modify `main`.

## Stages

### Stage 0: schema and shared plumbing
- `packages/db/src/schema.ts`, `packages/db/src/collab-schema.ts`, migrations `0005`-`0007` + snapshots + journal,
  `packages/db/src/schema.test.ts`.
- `packages/shared`: `link-access.ts`, new exports in `index.ts` and `package.json`. Skip `realtime-bus`.
- `packages/ui/src/icons` additions (eye icon etc.) and its test.
- Done when: tsc and db schema tests pass, `pnpm db:migrate` applies cleanly to a fresh `spektrum_unit` DB.

### Stage 1: editor AI surfaces and completions
- `editor/inline-ai-menu.tsx`, `editor/monaco-bridge.ts`, `editor/monaco-editor.tsx`, `editor/languages/index.ts`,
  `editor/latex-completions.ts`, `components/editor/formula-preview.tsx`.
- Ctrl+K inline AI: the neutral hunks of `editor-client.tsx`, `composer/use-chat.ts`, `lib/ai/tools.ts`.
- Comments: `lib/comments.ts`, `api/projects/[projectId]/comments/route.ts`, `info-panel/comments.tsx`.
- `dialogs/move-to-file-dialog.tsx`, `loading.tsx` skeletons, `use-autosave.ts`, `globals.css` hunks.
- Done when: unit tests for these pass and the AI e2e suite (`pnpm test:ai`) still passes against `main`'s compile path.

### Stage 2: PDF to source sync
- `components/pdf/{pdf-selection-store,use-pdf-back-sync,use-sync-backward}.ts*`, `pdf-viewer.tsx`, `pdf-chrome.tsx`,
  `lib/synctex-client.ts`, the synctex shape in `packages/shared/src/compile.ts` (hand-merge).
- Done when: unit tests pass; use `main`'s synctex route (not `synctex/url`).

### Stage 3: access control, sharing, contributor chat, feedback
- `lib/access.ts` and its use in routes (owner check becomes project-access check), `share-tokens.ts`, `link-access`,
  invites/collaborators/sharing/share-redeem routes, `proxy.ts` neutral hunks, `join/[token]` and `share/[token]` pages,
  `info-panel/{share-dialog,access-menu}.tsx`, `projects.ts`, `render-store.ts` (project-scoped getters only).
- `lib/team-chat.ts`, `messages/route.ts`, `sidebar/team-chat.tsx`, `chat-list.tsx`, `project-sidebar.tsx`.
- `feedback/*`, `api/feedback/route.ts`.
- Done when: unit tests pass and the behavioural e2e suite (`pnpm test:e2e`) passes. Owners keep all prior access.

### Stage 4: public signup and Google OAuth (closed by default)
- `app/signup/*`, `auth/auth.ts`, `auth/signup-gate.ts`, `auth/route-errors.ts`, `login/*`, `rate-limit.ts` neutral hunks,
  env vars for Google, `.env.example`. `main`'s default stays closed unless the env flag opens it. Document Google setup in `docs/`.
- Done when: gate tests pass, signup is closed with a clean env, and `docs/` explains opening it.

### Stage 5: docs and wrap-up
- Update `README.md`, `docs/*` for the new features (no serverless docs), add a short `TODO.md` of what was left behind
  (collab transport, serverless-only items). Run the full suite: `pnpm test`, tsc, lint, `pnpm test:e2e`, `pnpm test:ai`.
- Done when: all green, `git diff main --stat` contains none of the Hard rule 1 paths.

## Final check (reviewer)
`git diff main --name-only | grep -E 'vercel|wasm|upload/|uploads/|serverless|rate-limit-rest|realtime|siglum'` returns nothing.
