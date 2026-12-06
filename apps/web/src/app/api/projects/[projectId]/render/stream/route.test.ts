// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const PROJECT_ID = "00000000-0000-4000-8000-00000000000c";

const state = vi.hoisted(() => ({
  principal: null as
    | null
    | { kind: "user"; id: string; role: string }
    | { kind: "guest"; id: string; projectId: string; displayName: string; colour: string },
  role: "viewer" as string,
  denied: null as null | "project" | "project_access",
  needed: [] as string[],
}));

vi.mock("@/lib/access", async () => {
  const { UnauthorizedError, ForbiddenError } = await import("@/auth/session");
  return {
    resolvePrincipal: async () => state.principal,
    requireProjectAccess: async (_p: unknown, projectId: string, needed: string) => {
      state.needed.push(needed);
      if (!state.principal) throw new UnauthorizedError();
      if (state.denied) throw new ForbiddenError(state.denied);
      return {
        principal: state.principal,
        project: { id: projectId, ownerId: "owner-1" },
        role: state.role,
      };
    },
  };
});

const renderStore = vi.hoisted(() => ({
  getLatestRenderForProject: vi.fn(async () => ({
    render: {
      revision: "a".repeat(64),
      status: "ok",
      mainFile: "main.tex",
      stats: null,
      diagnostics: [],
      durationMs: 12,
      createdAt: new Date(),
      pdfUrl: null,
      lastOkRevision: "a".repeat(64),
      isCurrent: true,
    },
    revisionHash: "a".repeat(64),
  })),
  getLatestRender: vi.fn(async () => null),
}));

vi.mock("@/lib/render-store", () => renderStore);

const subscriber = vi.hoisted(() => ({
  subscribe: vi.fn(async () => 1),
  on: vi.fn(),
  off: vi.fn(),
  unsubscribe: vi.fn(async () => 1),
  disconnect: vi.fn(),
}));

vi.mock("@spektrum/shared/rate-limit", () => ({
  getRedis: () => ({ duplicate: () => subscriber }),
}));

import { GET } from "./route";

const viewer = () => ({ kind: "user" as const, id: "u1", role: "viewer" });
const guest = () => ({
  kind: "guest" as const,
  id: "guest-abc",
  projectId: PROJECT_ID,
  displayName: "Guest ABCD",
  colour: "#e0567b",
});

beforeEach(() => {
  vi.clearAllMocks();
  state.principal = viewer();
  state.role = "viewer";
  state.denied = null;
  state.needed = [];
});

async function call(): Promise<{ res: Response; frame: string }> {
  const abort = new AbortController();
  const req = new Request(
    `http://localhost:3000/api/projects/${PROJECT_ID}/render/stream`,
    { signal: abort.signal },
  ) as never;
  const res = await GET(req, {
    params: Promise.resolve({ projectId: PROJECT_ID }),
  } as never);
  let frame = "";
  if (res.body) {
    const reader = res.body.getReader();
    const { value } = await reader.read();
    frame = new TextDecoder().decode(value);
    abort.abort();
    await reader.cancel().catch(() => undefined);
  }
  return { res, frame };
}

describe("GET /api/projects/:id/render/stream", () => {
  it("streams render status to a viewer member", async () => {
    const { res, frame } = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(frame).toContain("event: status");
    expect(frame).toContain("a".repeat(64));
    expect(state.needed).toEqual(["viewer"]);
    expect(renderStore.getLatestRenderForProject).toHaveBeenCalledWith(PROJECT_ID);
    expect(renderStore.getLatestRender).not.toHaveBeenCalled();
  });

  it("streams to a link guest without a session", async () => {
    state.principal = guest();
    state.role = "editor";
    const { res, frame } = await call();
    expect(res.status).toBe(200);
    expect(frame).toContain("event: status");
  });

  it("404s a principal with no access to the project", async () => {
    state.denied = "project";
    const { res } = await call();
    expect(res.status).toBe(404);
    expect(renderStore.getLatestRenderForProject).not.toHaveBeenCalled();
  });

  it("401s without a principal", async () => {
    state.principal = null;
    const { res } = await call();
    expect(res.status).toBe(401);
  });
});
