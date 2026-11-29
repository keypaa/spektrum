// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const PROJECT_ID = "00000000-0000-4000-8000-000000000000";
const DOC_ID = "11111111-1111-4111-8111-111111111111";

const state = vi.hoisted(() => ({
  principal: null as null | { kind: "user"; id: string; role: string } | { kind: "guest"; id: string; projectId: string; displayName: string; colour: string },
  role: "editor" as string,
  member: true,
  denied: false,
  needed: [] as string[],
  sharingChecks: 0,
  calls: [] as Array<Record<string, unknown>>,
}));

const guest = () => ({ kind: "guest" as const, id: "guest-abc", projectId: PROJECT_ID, displayName: "Guest ABCD", colour: "#e0567b" });
const _member = () => ({ kind: "user" as const, id: "u1", role: "member" });

vi.mock("@/auth/session", async (io) => {
  const actual = await io<typeof import("@/auth/session")>();
  return { ...actual, requireUser: vi.fn(async () => { throw new actual.UnauthorizedError(); }) };
});

vi.mock("@/lib/access", async () => {
  const RANK: Record<string, number> = { owner: 3, editor: 2, viewer: 1 };
  const { UnauthorizedError, ForbiddenError } = await import("@/auth/session");
  return {
    resolvePrincipal: async () => state.principal,
    requireProjectAccess: async (_p: unknown, projectId: string, needed: string) => {
      state.needed.push(needed);
      if (!state.principal) throw new UnauthorizedError();
      if ((RANK[state.role] ?? 0) < (RANK[needed] ?? 0)) throw new ForbiddenError("project_access");
      return { principal: state.principal, project: { id: projectId, ownerId: "owner-1" }, role: state.role };
    },
    requireProjectSharingAccess: async (_p: unknown, projectId: string) => {
      state.sharingChecks += 1;
      const p = state.principal;
      if (!p || p.kind === "guest" || !state.member) throw new ForbiddenError("sharing");
      return { principal: p, project: { id: projectId, ownerId: "owner-1" }, role: state.role };
    },
    isGuestPrincipal: (p: { kind: string }) => p.kind === "guest",
  };
});


vi.mock("@/lib/compile-request", () => {
  const enqueue = vi.fn(async (userId: string, projectId: string, mainFile: string, options: { force?: boolean }) => {
    state.calls.push({ fn: "enqueueProjectCompileForProject", userId, projectId, mainFile, options });
    return { kind: "enqueued" as const, revision: "a".repeat(64) };
  });
  const forPrincipal = vi.fn(async (access: { project: { id: string } }, mainFile: string, options: { force?: boolean; ipHop?: string }) => {
    state.calls.push({
      fn: "enqueueProjectCompileForPrincipal",
      userId: access.project.id,
      projectId: access.project.id,
      mainFile,
      options,
    });
    return { kind: "enqueued" as const, revision: "a".repeat(64) };
  });
  return {
    enqueueProjectCompile: (user: { id: string }, projectId: string, mainFile: string, options: { force?: boolean }) =>
      enqueue(user.id, projectId, mainFile, options),
    enqueueProjectCompileForProject: enqueue,
    enqueueProjectCompileForPrincipal: forPrincipal,
  };
});

import { POST } from "./route";
import { enqueueProjectCompileForPrincipal } from "@/lib/compile-request";

beforeEach(() => {
  vi.clearAllMocks();
  state.principal = guest();
  state.role = "editor";
  state.member = true;
  state.denied = false;
  state.needed = [];
  state.sharingChecks = 0;
  state.calls = [];
});

const req = (url: string, method = "GET", body?: unknown) =>
  new Request(url, {
    method,
    headers: { origin: "http://localhost:3000", "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }) as never;
const ctxProject = (projectId = PROJECT_ID) => ({ params: Promise.resolve({ projectId }) }) as never;
const _ctxDoc = (projectId = PROJECT_ID, documentId = DOC_ID) =>
  ({ params: Promise.resolve({ projectId, documentId }) }) as never;

const url = "http://localhost:3000/api/projects/" + PROJECT_ID + "/compile";

describe("POST /api/projects/:id/compile", () => {
  it("lets a guest compile at viewer level", async () => {
    state.role = "viewer";
    const res = await POST(req(url, "POST", { mainFile: "main.tex" }), ctxProject());
    expect(res.status).toBe(202);
    expect(state.needed).toEqual(["viewer"]);
    expect(enqueueProjectCompileForPrincipal).toHaveBeenCalled();
    expect(state.calls[0]).toMatchObject({
      fn: "enqueueProjectCompileForPrincipal",
      mainFile: "main.tex",
    });
  });

  it("passes the forwarded hop into the compile budget identity", async () => {
    const forwarded = new Request(url, {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.7, 10.0.0.1",
      },
      body: JSON.stringify({ mainFile: "main.tex" }),
    }) as never;
    expect((await POST(forwarded, ctxProject())).status).toBe(202);
    expect(state.calls[0]).toMatchObject({ options: { ipHop: "203.0.113.7" } });
  });

  it("401 without a principal and 403 when denied", async () => {
    state.principal = null;
    expect((await POST(req(url, "POST", { mainFile: "main.tex" }), ctxProject())).status).toBe(401);
    state.principal = guest();
    state.role = "none";
    expect((await POST(req(url, "POST", { mainFile: "main.tex" }), ctxProject())).status).toBe(403);
    expect(enqueueProjectCompileForPrincipal).not.toHaveBeenCalled();
  });
});
