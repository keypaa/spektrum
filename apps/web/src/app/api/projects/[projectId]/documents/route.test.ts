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
  getDocumentByPathForProject: vi.fn(async (projectId: string, path: string) => {
    state.calls.push({ fn: "getDocumentByPathForProject", projectId, path });
    return { id: DOC_ID, path, kind: "tex", content: "hi", blobKey: null, updatedAt: "2026-01-01T00:00:00Z" };
  }),
  createDocument: vi.fn(async (ownerId: string, projectId: string, path: string) => {
    state.calls.push({ fn: "createDocument", ownerId, projectId, path });
    return { id: DOC_ID, path, kind: "tex", content: null, updatedAt: "2026-01-01T00:00:00Z" };
  }),
}));

import { GET, POST } from "./route";
import { createDocument, getDocumentByPathForProject } from "@/lib/documents";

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

const documentsUrl = "http://localhost:3000/api/projects/" + PROJECT_ID + "/documents";

describe("GET /api/projects/:id/documents", () => {
  it("lets a guest read a document by path", async () => {
    state.role = "viewer";
    const res = await GET(req(documentsUrl + "?path=main.tex"), ctxProject());
    expect(res.status).toBe(200);
    expect((await res.json()).document.content).toBe("hi");
    expect(state.needed).toEqual(["viewer"]);
    expect(getDocumentByPathForProject).toHaveBeenCalledWith(PROJECT_ID, "main.tex");
  });

  it("401 without a principal", async () => {
    state.principal = null;
    expect((await GET(req(documentsUrl + "?path=main.tex"), ctxProject())).status).toBe(401);
  });

  it("shared file visible to member/link guest", async () => {
    // A file added to a shared project (POST is member-only) must be readable
    // by both a registered member and an anonymous link visitor. Assert the
    // returned document itself, not merely that the mock was invoked.
    state.principal = member();
    state.role = "editor";
    state.member = true;
    const created = await POST(
      req(documentsUrl, "POST", { path: "shared.tex" }),
      ctxProject(),
    );
    expect(created.status).toBe(201);
    const uploaded = (await created.json()).document;

    const readers = [
      [member(), "editor"],
      [guest(), "viewer"],
    ] as const;
    for (const [principal, role] of readers) {
      state.principal = principal;
      state.role = role;
      const res = await GET(
        req(documentsUrl + "?path=shared.tex"),
        ctxProject(),
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.document.id).toBe(uploaded.id);
      expect(body.document.path).toBe("shared.tex");
      expect(body.document.content).toBe("hi");
    }
    expect(getDocumentByPathForProject).toHaveBeenCalledWith(
      PROJECT_ID,
      "shared.tex",
    );
  });
});

describe("POST /api/projects/:id/documents", () => {
  it("creates a file for a registered editor member only", async () => {
    state.principal = member();
    state.role = "editor";
    const res = await POST(req(documentsUrl, "POST", { path: "new.tex" }), ctxProject());
    expect(res.status).toBe(201);
    expect(state.needed).toEqual(["editor"]);
    expect(state.sharingChecks).toBe(1);
    expect(createDocument).toHaveBeenCalledWith("owner-1", PROJECT_ID, "new.tex");
  });

  it("denies a guest file creation even with link-editor role", async () => {
    const res = await POST(req(documentsUrl, "POST", { path: "new.tex" }), ctxProject());
    expect(res.status).toBe(403);
    expect(state.sharingChecks).toBe(1);
    expect(createDocument).not.toHaveBeenCalled();
  });

  it("denies a viewer member file creation", async () => {
    state.principal = member();
    state.role = "viewer";
    expect((await POST(req(documentsUrl, "POST", { path: "new.tex" }), ctxProject())).status).toBe(403);
    expect(createDocument).not.toHaveBeenCalled();
  });
});
