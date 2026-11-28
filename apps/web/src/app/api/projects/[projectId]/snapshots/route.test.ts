// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const PROJECT_ID = "00000000-0000-4000-8000-000000000000";
const REVISION = "a".repeat(64);

const state = vi.hoisted(() => ({
  principal: null as null | { kind: "user"; id: string; role: string } | { kind: "guest"; id: string; projectId: string; displayName: string; colour: string },
  role: "viewer" as string,
  denied: false,
  needed: [] as string[],
  calls: [] as Array<Record<string, unknown>>,
}));

const guest = () => ({ kind: "guest" as const, id: "guest-abc", projectId: PROJECT_ID, displayName: "Guest ABCD", colour: "#e0567b" });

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
    requireProjectSharingAccess: async (_p: unknown, _projectId: string) => {
      throw new ForbiddenError("sharing");
    },
    isGuestPrincipal: (p: { kind: string }) => p.kind === "guest",
  };
});


vi.mock("@spektrum/db/snapshots", () => ({
  listSnapshots: vi.fn(async (userId: string, projectId: string) => {
    state.calls.push({ fn: "listSnapshots", userId, projectId });
    return [{ id: "s1", path: "main.tex", createdAt: "2026-01-01T00:00:00.000Z", author: "Owner", batchId: null, documentId: "d1" }];
  }),
}));

import { GET } from "./route";
import { listSnapshots } from "@spektrum/db/snapshots";

beforeEach(() => {
  vi.clearAllMocks();
  state.principal = guest();
  state.role = "viewer";
  state.denied = false;
  state.needed = [];
  state.calls = [];
});

const req = (url: string, headers: Record<string, string> = {}) =>
  new Request(url, { headers }) as never;
const _ctxRevision = (projectId = PROJECT_ID, revision = REVISION) =>
  ({ params: Promise.resolve({ projectId, revision }) }) as never;
const ctxProject = (projectId = PROJECT_ID) => ({ params: Promise.resolve({ projectId }) }) as never;

const url = "http://localhost:3000/api/projects/" + PROJECT_ID + "/snapshots";

describe("GET /snapshots", () => {
  it("lets a guest read snapshots scoped by the project's owner", async () => {
    const res = await GET(req(url), ctxProject());
    expect(res.status).toBe(200);
    expect((await res.json()).snapshots).toHaveLength(1);
    expect(state.needed).toEqual(["viewer"]);
    expect(listSnapshots).toHaveBeenCalledWith("owner-1", PROJECT_ID);
  });

  it("401 without a principal and 403 when denied", async () => {
    state.principal = null;
    expect((await GET(req(url), ctxProject())).status).toBe(401);
    state.principal = guest();
    state.role = "none";
    expect((await GET(req(url), ctxProject())).status).toBe(403);
  });
});
