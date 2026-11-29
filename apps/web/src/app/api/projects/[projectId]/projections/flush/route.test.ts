// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const PROJECT_ID = "00000000-0000-4000-8000-000000000000";

const state = vi.hoisted(() => ({
  principal: null as null | { kind: "user"; id: string; role: string } | { kind: "guest"; id: string; projectId: string; displayName: string; colour: string },
  role: "editor" as string,
  needed: [] as string[],
  flushed: [] as string[],
}));

const guest = () => ({
  kind: "guest" as const,
  id: "guest-abc",
  projectId: PROJECT_ID,
  displayName: "Guest ABCD",
  colour: "#e0567b",
});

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

vi.mock("@/lib/yjs-store", () => ({
  flushProject: vi.fn(async (projectId: string) => {
    state.flushed.push(projectId);
    return "b".repeat(64);
  }),
}));

import { POST } from "./route";

const req = () => new Request(`http://localhost:3000/api/projects/${PROJECT_ID}/projections/flush`, { method: "POST" }) as never;
const ctx = (projectId = PROJECT_ID) => ({ params: Promise.resolve({ projectId }) }) as never;

beforeEach(() => {
  state.principal = guest();
  state.role = "editor";
  state.needed = [];
  state.flushed = [];
});

describe("POST /api/projects/:id/projections/flush", () => {
  it("projects for a link guest with editor access", async () => {
    const res = await POST(req(), ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revision: "b".repeat(64) });
    expect(state.needed).toEqual(["viewer"]);
    expect(state.flushed).toEqual([PROJECT_ID]);
  });

  it("lets a registered member trigger the barrier", async () => {
    state.principal = { kind: "user", id: "u1", role: "member" };
    expect((await POST(req(), ctx())).status).toBe(200);
    expect(state.flushed).toEqual([PROJECT_ID]);
  });

  it("401 without a principal, 403 for a viewer-only visitor, 404 for a bad id", async () => {
    state.principal = null;
    expect((await POST(req(), ctx())).status).toBe(401);
    state.principal = guest();
    state.role = "none";
    expect((await POST(req(), ctx())).status).toBe(403);
    state.role = "editor";
    expect((await POST(req(), ctx("not-a-uuid"))).status).toBe(404);
    expect(state.flushed).toEqual([]);
  });
});
