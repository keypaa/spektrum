// @vitest-environment node
// This test mocks BOTH auth entry points once: requireUser for registered
// callers and resolvePrincipal for the guest fallback. Task 10 extends the
// commit route without needing to edit this auth shape again.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
import type { CommitRenderBody, CommitRenderErrorCode } from "@/lib/render-commit";
import type { ProjectAccess } from "@/lib/access";

const PROJECT_ID = "00000000-0000-4000-8000-000000000000";
const PDF_KEY = "u/u1/render/11111111-1111-4000-8000-000000000000.pdf";
const RANK: Record<string, number> = { owner: 3, editor: 2, viewer: 1 };

const state = vi.hoisted(() => ({
  user: null as null | { id: string; email: string; role: string },
  principal: null as null | { kind: "user"; id: string; role: string } | { kind: "guest"; id: string; projectId: string; displayName: string; colour: string },
  role: "editor" as string,
  error: null as CommitRenderErrorCode | null,
  needed: [] as string[],
  requireUserCalls: 0,
  resolvePrincipalCalls: 0,
  calls: [] as Array<{ fn: string; access: ProjectAccess; projectId: string; body: CommitRenderBody }>,
}));

const guest = () => ({ kind: "guest" as const, id: "guest-abc", projectId: PROJECT_ID, displayName: "Guest ABCD", colour: "#e0567b" });

vi.mock("@/auth/session", async (io) => {
  const actual = await io<typeof import("@/auth/session")>();
  return {
    ...actual,
    requireUser: async () => {
      state.requireUserCalls += 1;
      if (!state.user) throw new actual.UnauthorizedError();
      return state.user;
    },
  };
});

vi.mock("@/lib/access", async () => {
  const { UnauthorizedError, ForbiddenError } = await import("@/auth/session");
  return {
    resolvePrincipal: async () => {
      state.resolvePrincipalCalls += 1;
      return state.principal;
    },
    requireProjectAccess: async (principal: unknown, projectId: string, needed: string) => {
      state.needed.push(needed);
      if (!principal) throw new UnauthorizedError();
      if ((RANK[state.role] ?? 0) < (RANK[needed] ?? 0)) throw new ForbiddenError("project_access");
      return {
        principal,
        project: { id: projectId, ownerId: "owner-1" },
        role: state.role as ProjectAccess["role"],
      };
    },
  };
});

vi.mock("@/lib/render-commit", async (io) => {
  const actual = await io<typeof import("@/lib/render-commit")>();
  const commit = async (fn: string, access: ProjectAccess, projectId: string, body: CommitRenderBody) => {
    state.calls.push({ fn, access, projectId, body });
    if (state.error) throw new actual.CommitRenderError(state.error);
    return { revision: body.revision };
  };
  return {
    ...actual,
    commitRender: async (userId: string, projectId: string, body: CommitRenderBody) =>
      commit(
        "commitRender",
        { principal: { kind: "user", id: userId, role: "owner" }, project: { id: projectId, ownerId: userId }, role: "owner" },
        projectId,
        body,
      ),
    commitRenderForPrincipal: async (access: ProjectAccess, projectId: string, body: CommitRenderBody) =>
      commit("commitRenderForPrincipal", access, projectId, body),
  };
});

// Task 10 adds the projection flush here; keep it stubbed from the start so
// its route change needs no test edit.
vi.mock("@/lib/yjs-store", () => ({ flushProject: vi.fn(async () => "revision") }));

import { flushProject } from "@/lib/yjs-store";
import { POST } from "./route";

const validBody: CommitRenderBody = {
  revision: "a".repeat(64),
  mainFile: "main.tex",
  pdfKey: PDF_KEY,
  synctexKey: null,
  log: "ok",
  diagnostics: [],
  stats: null,
  durationMs: 42,
};

const req = (
  body: unknown = validBody,
  origin = "http://localhost:3000",
  projectId = PROJECT_ID,
) =>
  new Request(`http://localhost:3000/api/projects/${projectId}/renders`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as never;

const ctx = (projectId = PROJECT_ID) =>
  ({ params: Promise.resolve({ projectId }) }) as never;

beforeEach(() => {
  state.user = { id: "u1", email: "u@x", role: "owner" };
  state.principal = null;
  state.role = "editor";
  state.error = null;
  state.needed = [];
  state.requireUserCalls = 0;
  state.resolvePrincipalCalls = 0;
  state.calls = [];
});

function registered() {
  state.user = { id: "u1", email: "u@x", role: "owner" };
  state.principal = { kind: "user", id: "u1", role: "owner" };
  state.role = "owner";
}

describe("POST /api/projects/:projectId/renders", () => {
  it("401 unauthenticated, 403 cross-origin, 404 for a bad project id", async () => {
    state.user = null;
    state.principal = null;
    expect((await POST(req(), ctx())).status).toBe(401);
    registered();
    expect((await POST(req(validBody, "http://evil.test"), ctx())).status).toBe(403);
    expect((await POST(req(), ctx("not-a-uuid"))).status).toBe(404);
    expect(state.calls).toEqual([]);
  });

  it("commits a valid body for the signed-in owner without resolving a guest", async () => {
    registered();
    const res = await POST(req(), ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revision: validBody.revision });
    expect(state.requireUserCalls).toBeGreaterThan(0);
    expect(state.resolvePrincipalCalls).toBe(0);
    expect(state.needed).toEqual(["viewer"]);
    expect(state.calls).toEqual([
      {
        fn: "commitRenderForPrincipal",
        access: { principal: { kind: "user", id: "u1", role: "owner" }, project: { id: PROJECT_ID, ownerId: "owner-1" }, role: "owner" },
        projectId: PROJECT_ID,
        body: validBody,
      },
    ]);
  });

  it("falls back to resolvePrincipal for a guest and commits with verified owner access", async () => {
    state.user = null;
    state.principal = guest();
    state.role = "editor";
    const res = await POST(req(), ctx());
    expect(res.status).toBe(200);
    expect(state.requireUserCalls).toBeGreaterThan(0);
    expect(state.resolvePrincipalCalls).toBeGreaterThan(0);
    expect(state.needed).toEqual(["viewer"]);
    expect(flushProject).toHaveBeenCalledWith(PROJECT_ID);
    expect(state.calls).toEqual([
      {
        fn: "commitRenderForPrincipal",
        access: { principal: guest(), project: { id: PROJECT_ID, ownerId: "owner-1" }, role: "editor" },
        projectId: PROJECT_ID,
        body: validBody,
      },
    ]);
  });

  it("commits a render for a viewer (compile is allowed; no document is mutated)", async () => {
    registered();
    state.role = "viewer";
    const res = await POST(req(), ctx());
    expect(res.status).toBe(200);
    expect(state.needed).toEqual(["viewer"]);
    expect(state.calls).toEqual([
      {
        fn: "commitRenderForPrincipal",
        access: { principal: { kind: "user", id: "u1", role: "owner" }, project: { id: PROJECT_ID, ownerId: "owner-1" }, role: "viewer" },
        projectId: PROJECT_ID,
        body: validBody,
      },
    ]);
  });

  it("maps commit failures to their HTTP status", async () => {
    const cases: Array<[CommitRenderErrorCode, number]> = [
      ["not_found", 404],
      ["bad_request", 400],
      ["too_large", 413],
    ];
    for (const [code, status] of cases) {
      registered();
      state.error = code;
      const res = await POST(req(), ctx());
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ error: code });
    }
  });

  it("400 for a malformed body without committing", async () => {
    registered();
    expect((await POST(req(null), ctx())).status).toBe(400);
    expect((await POST(req({ ...validBody, revision: "short" }), ctx())).status).toBe(400);
    expect(
      (await POST(req({ ...validBody, diagnostics: [{ severity: "bogus" }] }), ctx())).status,
    ).toBe(400);
    expect(state.calls).toEqual([]);
  });
});
