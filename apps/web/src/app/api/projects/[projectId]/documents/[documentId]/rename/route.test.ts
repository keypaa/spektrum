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
const member = () => ({ kind: "user" as const, id: "u1", role: "member" });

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


vi.mock("@/lib/documents", () => ({
  DocumentPathError: class DocumentPathError extends Error {},
  DuplicatePathError: class DuplicatePathError extends Error {},
  ProjectNotFoundError: class ProjectNotFoundError extends Error {},
  renameDocument: vi.fn(async (ownerId: string, projectId: string, documentId: string, path: string) => {
    state.calls.push({ fn: "renameDocument", ownerId, projectId, documentId, path });
    return { id: documentId, path, kind: "tex", content: null, updatedAt: "2026-01-01T00:00:00Z" };
  }),
}));

import { POST } from "./route";
import { renameDocument } from "@/lib/documents";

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
const _ctxProject = (projectId = PROJECT_ID) => ({ params: Promise.resolve({ projectId }) }) as never;
const ctxDoc = (projectId = PROJECT_ID, documentId = DOC_ID) =>
  ({ params: Promise.resolve({ projectId, documentId }) }) as never;

const url = "http://localhost:3000/api/projects/" + PROJECT_ID + "/documents/" + DOC_ID + "/rename";

describe("POST /documents/:documentId/rename", () => {
  it("renames for a registered editor member", async () => {
    state.principal = member();
    state.role = "editor";
    const res = await POST(req(url, "POST", { path: "new.tex" }), ctxDoc());
    expect(res.status).toBe(200);
    expect(state.needed).toEqual(["editor"]);
    expect(state.sharingChecks).toBe(1);
    expect(renameDocument).toHaveBeenCalledWith("owner-1", PROJECT_ID, DOC_ID, "new.tex");
  });

  it("denies a guest and a viewer member", async () => {
    expect((await POST(req(url, "POST", { path: "new.tex" }), ctxDoc())).status).toBe(403);
    expect(renameDocument).not.toHaveBeenCalled();
    state.principal = member();
    state.role = "viewer";
    expect((await POST(req(url, "POST", { path: "new.tex" }), ctxDoc())).status).toBe(403);
    expect(renameDocument).not.toHaveBeenCalled();
  });
});
