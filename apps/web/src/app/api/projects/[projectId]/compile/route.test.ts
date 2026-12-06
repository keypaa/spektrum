// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/documents", () => ({
  DocumentPathError: class DocumentPathError extends Error {},
}));

const PROJECT_ID = "00000000-0000-4000-8000-00000000000b";

const state = vi.hoisted(() => ({
  principal: null as null | { kind: "user"; id: string; role: string } | { kind: "guest"; id: string; projectId: string; displayName: string; colour: string },
  role: "editor" as string,
  needed: [] as string[],
}));

const enqueue = vi.hoisted(() =>
  vi.fn(async () => ({ kind: "cached", revision: "a".repeat(64) })),
);

vi.mock("@/lib/access", async () => {
  const { UnauthorizedError, ForbiddenError } = await import("@/auth/session");
  const RANK: Record<string, number> = { owner: 3, editor: 2, viewer: 1 };
  return {
    resolvePrincipal: async () => state.principal,
    requireProjectAccess: async (_p: unknown, projectId: string, needed: string) => {
      state.needed.push(needed);
      if (!state.principal) throw new UnauthorizedError();
      if ((RANK[state.role] ?? 0) < (RANK[needed] ?? 0)) {
        throw new ForbiddenError("project_access");
      }
      return {
        principal: state.principal,
        project: { id: projectId, ownerId: "owner-1" },
        role: state.role,
      };
    },
  };
});

vi.mock("@/lib/compile-request", () => ({
  enqueueProjectCompileForPrincipal: enqueue,
}));

import { POST } from "./route";

const member = () => ({ kind: "user" as const, id: "u1", role: "member" });

beforeEach(() => {
  vi.clearAllMocks();
  state.principal = member();
  state.role = "editor";
  state.needed = [];
});

const req = () =>
  new Request(`http://localhost:3000/api/projects/${PROJECT_ID}/compile`, {
    method: "POST",
    headers: { origin: "http://localhost:3000", "content-type": "application/json" },
    body: JSON.stringify({ mainFile: "main.tex" }),
  }) as never;
const ctx = () => ({ params: Promise.resolve({ projectId: PROJECT_ID }) }) as never;

describe("POST /api/projects/:id/compile", () => {
  it("enqueues for an editor", async () => {
    const res = await POST(req(), ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revision: "a".repeat(64), cached: true });
    expect(state.needed).toEqual(["editor"]);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("rejects a viewer with 403 and spends no compile budget", async () => {
    state.role = "viewer";
    const res = await POST(req(), ctx());
    expect(res.status).toBe(403);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("401s without a principal", async () => {
    state.principal = null;
    expect((await POST(req(), ctx())).status).toBe(401);
    expect(enqueue).not.toHaveBeenCalled();
  });
});
