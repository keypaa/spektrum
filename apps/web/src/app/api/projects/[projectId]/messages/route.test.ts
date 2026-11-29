// @vitest-environment node
import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, pool } from "@spektrum/db";
import { projectMembers, projectMessages, projects, users } from "@spektrum/db/schema";
import { loadWebEnv } from "@spektrum/shared/env";
import { signLinkAccess } from "@/lib/access";

const ids = vi.hoisted(() => ({
  owner: "msg-owner",
  member: "msg-member",
  stranger: "msg-stranger",
  project: "00000000-0000-4000-8000-000000000055",
  soloProject: "00000000-0000-4000-8000-000000000056",
}));

const TOKEN = "a-share-token-for-team-chat-tests";
const HASH = createHash("sha256").update(TOKEN).digest("hex");
const SOLO_HASH = createHash("sha256").update("solo-share-token").digest("hex");
const EXP = Math.floor(Date.now() / 1000) + 3600;

const authState = vi.hoisted(() => ({
  sessionUserId: null as string | null,
  sessionRole: "member" as string,
}));
const headerState = vi.hoisted(() => ({ headers: new Headers() }));

vi.mock("next/headers", () => ({ headers: async () => headerState.headers }));
vi.mock("@/auth/auth", () => ({
  auth: {
    api: {
      getSession: async () =>
        authState.sessionUserId
          ? { user: { id: authState.sessionUserId, role: authState.sessionRole } }
          : null,
    },
  },
}));

import { GET, POST } from "./route";

const origin = loadWebEnv().authUrl;
const url = (projectId = ids.project, query = "") =>
  `http://localhost:3000/api/projects/${projectId}/messages${query}`;
const ctx = (projectId = ids.project) =>
  ({ params: Promise.resolve({ projectId }) }) as never;
const req = (projectId: string, method: string, body?: unknown, query = "") =>
  new Request(url(projectId, query), {
    method,
    headers: {
      origin,
      "content-type": "application/json",
      cookie: headerState.headers.get("cookie") ?? "",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }) as never;

function asSession(userId: string, role = "member"): void {
  authState.sessionUserId = userId;
  authState.sessionRole = role;
  headerState.headers = new Headers();
}

function asLinkHolder(userId?: string): void {
  authState.sessionUserId = userId ?? null;
  authState.sessionRole = "member";
  const claims = userId
    ? { projectId: ids.project, tokenHash: HASH, userId, exp: EXP }
    : { projectId: ids.project, tokenHash: HASH, exp: EXP };
  headerState.headers = new Headers({
    cookie: `spektrum_link_access=${signLinkAccess(claims)}`,
  });
}

beforeAll(async () => {
  // Re-runs after an aborted test process can leave these fixture rows behind.
  await db.delete(projects).where(inArray(projects.id, [ids.project, ids.soloProject]));
  await db.delete(users).where(inArray(users.id, [ids.owner, ids.member, ids.stranger]));
  await db.insert(users).values([
    { id: ids.owner, email: `${ids.owner}@test.local`, name: "Team Owner", role: "owner" },
    { id: ids.member, email: `${ids.member}@test.local`, name: "Team Member" },
    { id: ids.stranger, email: `${ids.stranger}@test.local`, name: "Team Stranger" },
  ]);
  await db.insert(projects).values([
    { id: ids.project, ownerId: ids.owner, name: "Team chat", generalAccess: "link", shareTokenHash: HASH },
    { id: ids.soloProject, ownerId: ids.owner, name: "Solo", generalAccess: "link", shareTokenHash: SOLO_HASH },
  ]);
  await db.insert(projectMembers).values({
    projectId: ids.project,
    userId: ids.member,
    role: "editor",
  });
});

beforeEach(async () => {
  await db.delete(projectMessages).where(inArray(projectMessages.projectId, [ids.project, ids.soloProject]));
  asSession(ids.member);
});

afterEach(() => {
  vi.clearAllMocks();
});

afterAll(async () => {
  await db.delete(projectMessages).where(inArray(projectMessages.projectId, [ids.project, ids.soloProject]));
  await db.delete(projectMembers).where(eq(projectMembers.projectId, ids.project));
  await db.delete(projects).where(inArray(projects.id, [ids.project, ids.soloProject]));
  await db.delete(users).where(inArray(users.id, [ids.owner, ids.member, ids.stranger]));
  await pool.end();
});

describe("POST /api/projects/:id/messages", () => {
  it("member posts", async () => {
    const response = await POST(
      req(ids.project, "POST", { body: "Hello team", projectId: ids.soloProject }),
      ctx(),
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    // The project id comes from verified access, never from the request body.
    expect(body.message).toMatchObject({
      projectId: ids.project,
      userId: ids.member,
      body: "Hello team",
      authorName: "Team Member",
    });
    const rows = await db
      .select()
      .from(projectMessages)
      .where(eq(projectMessages.projectId, ids.project));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ projectId: ids.project, userId: ids.member, body: "Hello team" });
  });

  it("guest 403", async () => {
    asLinkHolder();
    expect((await POST(req(ids.project, "POST", { body: "Let me in" }), ctx())).status).toBe(403);
    expect((await GET(req(ids.project, "GET"), ctx())).status).toBe(403);

    // A registered link holder without a membership row is denied too.
    asLinkHolder(ids.stranger);
    expect((await POST(req(ids.project, "POST", { body: "Let me in" }), ctx())).status).toBe(403);
    expect((await GET(req(ids.project, "GET"), ctx())).status).toBe(403);
    expect(await db.select().from(projectMessages)).toEqual([]);
  });

  it("solo project member count check", async () => {
    asSession(ids.owner, "owner");
    expect((await GET(req(ids.soloProject, "GET"), ctx(ids.soloProject))).status).toBe(403);
    expect(
      (await POST(req(ids.soloProject, "POST", { body: "Anyone there?" }), ctx(ids.soloProject))).status,
    ).toBe(403);
    expect(await db.select().from(projectMessages)).toEqual([]);
  });
});

describe("GET /api/projects/:id/messages", () => {
  it("pagination", async () => {
    await db.insert(projectMessages).values([
      { projectId: ids.project, userId: ids.member, body: "oldest", createdAt: new Date("2026-11-20T10:00:00.000Z") },
      { projectId: ids.project, userId: ids.owner, body: "middle", createdAt: new Date("2026-11-20T10:01:00.000Z") },
      { projectId: ids.project, userId: ids.member, body: "newest", createdAt: new Date("2026-11-20T10:02:00.000Z") },
    ]);

    const first = await GET(req(ids.project, "GET", undefined, "?limit=2"), ctx());
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody.messages.map((m: { body: string }) => m.body)).toEqual(["middle", "newest"]);

    const before = encodeURIComponent(firstBody.messages[0].createdAt);
    const older = await GET(req(ids.project, "GET", undefined, `?limit=2&before=${before}`), ctx());
    expect(older.status).toBe(200);
    expect((await older.json()).messages.map((m: { body: string }) => m.body)).toEqual(["oldest"]);
  });
});
