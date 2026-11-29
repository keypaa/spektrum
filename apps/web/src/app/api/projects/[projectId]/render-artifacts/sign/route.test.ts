// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@spektrum/shared/env", () => ({
  loadWebEnv: () => ({ authUrl: "http://localhost:3000" }),
}));

const PROJECT_ID = "00000000-0000-4000-8000-000000000000";
const OWNER = "owner-1";

const state = vi.hoisted(() => ({
  user: null as null | { id: string; email: string; role: string },
  principal: null as null | { kind: "user"; id: string; role: string } | { kind: "guest"; id: string; projectId: string; displayName: string; colour: string },
  role: "editor" as string,
  quota: { allowed: true, retryAfterMs: 0 },
  quotaCalls: [] as Array<{ id: string; bytes: number }>,
  presignCalls: [] as Array<{ bucket: string; key: string }>,
  resolveCalls: 0,
}));

const guest = (id = "guest-abc") => ({
  kind: "guest" as const,
  id,
  projectId: PROJECT_ID,
  displayName: "Guest ABCD",
  colour: "#e0567b",
});

vi.mock("@/auth/session", async (io) => {
  const actual = await io<typeof import("@/auth/session")>();
  return {
    ...actual,
    requireUser: async () => {
      if (!state.user) throw new actual.UnauthorizedError();
      return state.user;
    },
  };
});

vi.mock("@/lib/access", async () => {
  const { UnauthorizedError, ForbiddenError } = await import("@/auth/session");
  const RANK: Record<string, number> = { owner: 3, editor: 2, viewer: 1 };
  return {
    resolvePrincipal: async () => {
      state.resolveCalls += 1;
      return state.principal;
    },
    requireProjectAccess: async (_p: unknown, projectId: string, needed: string) => {
      if (!state.principal) throw new UnauthorizedError();
      if ((RANK[state.role] ?? 0) < (RANK[needed] ?? 0)) {
        throw new ForbiddenError("project_access");
      }
      return {
        principal: state.principal,
        project: { id: projectId, ownerId: OWNER },
        role: state.role,
      };
    },
  };
});

vi.mock("@spektrum/storage", () => ({
  presignUpload: vi.fn(async ({ bucket, key }: { bucket: string; key: string }) => {
    state.presignCalls.push({ bucket, key });
    return {
      url: `https://r2.test/${key}`,
      headers: { "Content-Type": "application/pdf" },
      expiresAt: new Date("2026-11-30T00:00:00.000Z"),
    };
  }),
}));

vi.mock("@/lib/upload/quotas", async (io) => {
  const actual = await io<typeof import("@/lib/upload/quotas")>();
  return {
    ...actual,
    consumeStorageQuota: vi.fn(async (id: string, bytes: number) => {
      state.quotaCalls.push({ id, bytes });
      return state.quota;
    }),
  };
});

import { assertScopedKey } from "@/lib/upload/scoped-key";
import { POST } from "./route";

const body = (overrides: Record<string, unknown> = {}) => ({
  kind: "render",
  ext: "pdf",
  contentType: "application/pdf",
  sizeBytes: 1024,
  ...overrides,
});

const req = (value: unknown = body(), origin = "http://localhost:3000") =>
  new Request(`http://localhost:3000/api/projects/${PROJECT_ID}/render-artifacts/sign`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(value),
  }) as never;
const ctx = (projectId = PROJECT_ID) => ({ params: Promise.resolve({ projectId }) }) as never;

beforeEach(() => {
  state.user = null;
  state.principal = guest();
  state.role = "editor";
  state.quota = { allowed: true, retryAfterMs: 0 };
  state.quotaCalls = [];
  state.presignCalls = [];
  state.resolveCalls = 0;
});

describe("POST /api/projects/:id/render-artifacts/sign", () => {
  it("mints only an owner-scoped render key for a link guest", async () => {
    const res = await POST(req(), ctx());
    expect(res.status).toBe(201);
    const result = await res.json();
    expect(assertScopedKey(OWNER, "render", result.key)).toBe(true);
    expect(result.key).toMatch(/^u\/owner-1\/render\/[0-9a-f-]{36}\.pdf$/);
    expect(state.presignCalls).toEqual([{ bucket: "pdf", key: result.key }]);
  });

  it("charges guest storage quota to the guest, never the owner", async () => {
    await POST(req(), ctx());
    expect(state.quotaCalls).toEqual([{ id: "guest-abc", bytes: 1024 }]);
    expect(state.quotaCalls.some((c) => c.id === OWNER)).toBe(false);
  });

  it("falls back to the forwarded hop when the guest has no id", async () => {
    state.principal = guest("");
    const forwarded = new Request(
      `http://localhost:3000/api/projects/${PROJECT_ID}/render-artifacts/sign`,
      {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          "x-forwarded-for": "203.0.113.7, 10.0.0.1",
        },
        body: JSON.stringify(body()),
      },
    ) as never;
    await POST(forwarded, ctx());
    expect(state.quotaCalls).toEqual([{ id: "ip-203.0.113.7", bytes: 1024 }]);
  });

  it("uses the session identity for a registered member without resolving a guest", async () => {
    state.user = { id: "u1", email: "u@x", role: "member" };
    state.principal = { kind: "user", id: "u1", role: "member" };
    await POST(req(), ctx());
    expect(state.resolveCalls).toBe(0);
    expect(state.quotaCalls).toEqual([{ id: "u1", bytes: 1024 }]);
  });

  it("lets a viewer sign render artifacts because the keys are owner-scoped", async () => {
    state.role = "viewer";
    const res = await POST(req(), ctx());
    expect(res.status).toBe(201);
    const result = await res.json();
    expect(assertScopedKey(OWNER, "render", result.key)).toBe(true);
  });

  it("rejects a non-render kind, an oversize declaration, a bad id and a cross-origin request", async () => {
    expect((await POST(req(body({ kind: "workspace" })), ctx())).status).toBe(400);
    expect((await POST(req(body({ sizeBytes: 30 * 1024 * 1024 })), ctx())).status).toBe(413);
    expect((await POST(req(), ctx("not-a-uuid"))).status).toBe(404);
    expect((await POST(req(body(), "http://evil.test"), ctx())).status).toBe(403);
    expect(state.presignCalls).toEqual([]);
  });

  it("429s when the quota is exhausted", async () => {
    state.quota = { allowed: false, retryAfterMs: 12_000 };
    const res = await POST(req(), ctx());
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("12");
    expect(state.presignCalls).toEqual([]);
  });
});
