# Editor AI surfaces, completions, formula preview and PDF back-sync — design

Date: 2026-11-29. Status: proposed (owner decisions recorded). Branch: free-serverless-deploy.

## Intent and why
Prism shows four inline editor actions, an inline "ctrl K" affordance, LaTeX completions, a floating KaTeX formula preview, and PDF→source highlighting. Spektrum's editor currently has none of these; the owner wants them for day-one muscle memory.

## Decisions (owner + my calls)
1. Inline menu ships all four actions: Proofread, Comment, Move to file, Edit with AI. Comment and Move to file are implemented here (earlier spec deferral is overridden for this pass).
2. Ctrl+K focuses the existing composer thread with a preset prompt — no new thread store.
3. Completions = curated LaTeX command list + labels/macros parsed from the open project.
4. Formula preview appears automatically when the cursor is inside a math block, with a close button.
5. PDF text selection highlights mapped LaTeX lines automatically after a short debounce.
6. Contributor chat: dedicated `project_messages` table (project id, user id, body, createdAt); only owner + registered members may post; team chat hidden until the project has ≥2 members; AI chats unchanged.
7. Loading screens: add route-level `loading.tsx` skeletons for the editor and dashboard; no new vendor.
8. All work stays on free-serverless-deploy; one plan → one worktree → one native subagent; test DBs must not be shared concurrently.

## Goals / non-goals
Goals: the six UI behaviours above; tests that pin them; no regressions in compile/CRDT/auth.
Non-goals: comments/mentions review threads beyond a simple comment card; anonymous commenting; new AI provider; mobile layout; changes to main.

## Constraints
- Monaco 0.57, Yjs/Yjs binding live, Next 16 App Router, webpack build with BLAKE3 stub.
- Chat send API: `ChatController.send(text, thinking, pinnedPaths, displayText?, selection?, images?, options?)`.
- SyncTeX map in `@spektrum/shared/compile` (`SyncTexMap`) has forward and backward mappings.
- Comments currently a placeholder (`components/info-panel/comments.tsx`).
- PDF renders from `pdfjs-dist` text layer in `components/pdf/pdf-viewer.tsx`.

## Approaches
- Inline overlay component anchored to Monaco cursor vs. native Monaco content widget: native widget is chosen for reliability with Yjs rebinds.
- Completion provider registered once via `registerLanguages` (idempotent).
- Chat messages in a new Drizzle table rather than reusing AI threads (decision 6).

## Left to builder
Exact file names, test names, debounce values, snippet set, and task order are in the plans.
