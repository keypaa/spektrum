// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const PROJECT_ID = "00000000-0000-4000-8000-00000000000a";

const state = vi.hoisted(() => ({
  principal: null as null | { kind: "user"; id: string; role: string } | { kind: "guest"; id: string; projectId: string; displayName: string; colour: string },
  role: "editor" as string,
  needed: [] as string[],
  created: [] as Array<Record<string, unknown>>,
}));

const member = () => ({ kind: "user" as const, id: "u1", role: "member" });
const guest = () => ({ kind: "guest" as const, id: "guest-abc", projectId: PROJECT_ID, displayName: "Guest ABCD", colour: "#e0567b" });

vi.mock("@/lib/access", async () => {
  const { UnauthorizedError, ForbiddenError } = await import("@/auth/session");
  const RANK: Record<string, number> = { owner: 3, editor: 2, viewer: 1 };
  return {
    resolvePrincipal: async () => state.principal,
    requireProjectAccess: async (_p: unknown, projectId: string, needed: string) => {
      state.needed.push(needed);
      if (!state.principal) throw new UnauthorizedError();
      if ((RANK[state.role] ?? 0) < (RANK[needed] ?? 0)) throw new ForbiddenError("project_access");
      return { principal: state.principal, project: { id: projectId, ownerId: "owner-1" }, role: state.role };
    },
  };
});

vi.mock("@/lib/comments", () => ({
  listComments: vi.fn(async ({ projectId }: { projectId: string }) => [
    { id: "c1", projectId, userId: "u1", path: "main.tex", startLine: 1, endLine: 2, quote: "text", body: "A note", resolvedAt: null, createdAt: new Date() },
  ]),
  createComment: vi.fn(async (input: Record<string, unknown>) => {
    state.created.push(input);
    return { id: "c2", ...input };
  }),
}));

import { GET, POST } from "./route";
import { createComment, listComments } from "@/lib/comments";

beforeEach(() => {
  vi.clearAllMocks();
  state.principal = member();
  state.role = "editor";
  state.needed = [];
  state.created = [];
});

const req = (url: string, method = "GET", body?: unknown) =>
  new Request(url, {
    method,
    headers: { origin: "http://localhost:3000", "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }) as never;
const ctx = () => ({ params: Promise.resolve({ projectId: PROJECT_ID }) }) as never;
const url = `http://localhost:3000/api/projects/${PROJECT_ID}/comments`;
const body = {
  path: "main.tex",
  startLine: 12,
  endLine: 15,
  quote: "\\section{Introduction}",
  body: "Tighten this paragraph.",
};

describe("GET /api/projects/:id/comments", () => {
  it("lists project comments for an editor", async () => {
    const res = await GET(req(url), ctx());
    expect(res.status).toBe(200);
    expect((await res.json()).comments).toHaveLength(1);
    expect(state.needed).toEqual(["editor"]);
    expect(listComments).toHaveBeenCalledWith({ projectId: PROJECT_ID });
  });

  it("401s without a principal", async () => {
    state.principal = null;
    expect((await GET(req(url), ctx())).status).toBe(401);
  });
});

describe("POST /api/projects/:id/comments", () => {
  it("creates a comment for a registered editor", async () => {
    const res = await POST(req(url, "POST", body), ctx());
    expect(res.status).toBe(201);
    expect((await res.json()).comment.id).toBe("c2");
    expect(state.created).toEqual([{ projectId: PROJECT_ID, userId: "u1", ...body }]);
    expect(state.needed).toEqual(["editor"]);
  });

  it("rejects an empty comment body with 400", async () => {
    const res = await POST(req(url, "POST", { ...body, body: "   " }), ctx());
    expect(res.status).toBe(400);
    expect(createComment).not.toHaveBeenCalled();
  });

  it("rejects a whitespace-only quote with 400", async () => {
    const res = await POST(req(url, "POST", { ...body, quote: "   " }), ctx());
    expect(res.status).toBe(400);
    expect(createComment).not.toHaveBeenCalled();
  });

  it("403s a viewer and a link guest", async () => {
    state.role = "viewer";
    expect((await POST(req(url, "POST", body), ctx())).status).toBe(403);
    state.role = "editor";
    state.principal = guest();
    expect((await POST(req(url, "POST", body), ctx())).status).toBe(403);
    expect(createComment).not.toHaveBeenCalled();
  });
});
