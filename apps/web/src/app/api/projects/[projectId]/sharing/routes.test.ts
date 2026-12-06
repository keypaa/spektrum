// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, pool } from "@spektrum/db";
import { projectInvites, projectMembers, projects, users } from "@spektrum/db/schema";
import { loadWebEnv } from "@spektrum/shared/env";

const ids = vi.hoisted(() => ({
  owner: "route-owner",
  member: "route-member",
  admin: "route-admin",
  invitee: "route-invitee",
  project: "00000000-0000-4000-8000-000000000043",
}));

const state = vi.hoisted(() => ({
  role: "owner" as "owner" | "editor" | "viewer",
  kind: "user" as "user" | "guest",
  denied: false,
  allowed: true,
  cookiesDeleted: 0,
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    delete: () => { state.cookiesDeleted += 1; },
    set: () => undefined,
    get: () => undefined,
  }),
}));
vi.mock("@/lib/access", async () => {
  const { ForbiddenError } = await import("@/auth/session");
  return {
    LINK_ACCESS_COOKIE: "spektrum_link_access",
    resolvePrincipal: async () =>
      state.kind === "guest"
        ? { kind: "guest", id: "guest-1", projectId: ids.project, displayName: "Guest", colour: "#fff" }
        : { kind: "user", id: state.role === "owner" ? ids.owner : ids.member, role: state.role },
    requireProjectSharingAccess: async () => {
      if (state.denied || state.kind === "guest") throw new ForbiddenError("sharing");
      return {
        principal: { kind: "user", id: state.role === "owner" ? ids.owner : ids.member, role: state.role },
        project: { id: ids.project, ownerId: ids.owner },
        role: state.role,
      };
    },
  };
});
vi.mock("@spektrum/shared/rate-limit", () => ({
  BUDGETS: { shareInvite: { limit: 10, windowMs: 900_000 } },
  consume: async () => ({ allowed: state.allowed, retryAfterMs: 1000 }),
}));

import { GET as getSharing, PATCH as patchSharing } from "./route";
import { POST as postInvite } from "../invites/route";
import { PATCH as patchInvite, DELETE as deleteInvite } from "../invites/[inviteId]/route";
import { PATCH as patchCollaborator, DELETE as deleteCollaborator } from "../collaborators/[userId]/route";
import { DELETE as leaveProject } from "../collaborators/me/route";
import {
  createProjectInvite,
  hashShareToken,
  sealedShareLink,
  setGeneralAccess,
} from "@/lib/share-tokens";

const origin = loadWebEnv().authUrl;
const ctx = {
  project: { params: Promise.resolve({ projectId: ids.project }) },
  invite: (inviteId: string) => ({ params: Promise.resolve({ projectId: ids.project, inviteId }) }),
  user: (userId: string) => ({ params: Promise.resolve({ projectId: ids.project, userId }) }),
};

function req(method: string, body?: unknown) {
  return new Request(`http://localhost:3000/api/projects/${ids.project}/sharing`, {
    method,
    headers: { origin, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }) as never;
}

beforeAll(async () => {
  await db.insert(users).values([
    { id: ids.owner, email: `${ids.owner}@test.local`, name: "Owner", role: "owner" },
    { id: ids.member, email: `${ids.member}@test.local`, name: "Member", role: "member" },
    { id: ids.admin, email: `${ids.admin}@test.local`, name: "Admin", role: "admin" },
    { id: ids.invitee, email: `${ids.invitee}@test.local`, name: "Invitee" },
  ]);
  await db.insert(projects).values({ id: ids.project, ownerId: ids.owner, name: "Routes" });
});

beforeEach(async () => {
  state.role = "owner";
  state.kind = "user";
  state.denied = false;
  state.allowed = true;
  state.cookiesDeleted = 0;
  await db.delete(projectMembers).where(eq(projectMembers.projectId, ids.project));
  await db.delete(projectInvites).where(eq(projectInvites.projectId, ids.project));
  await setGeneralAccess(ids.project, "link");
});

afterEach(() => {
  vi.clearAllMocks();
});

afterAll(async () => {
  await db.delete(users).where(eq(users.id, ids.owner));
  await db.delete(users).where(eq(users.id, ids.member));
  await db.delete(users).where(eq(users.id, ids.admin));
  await db.delete(users).where(eq(users.id, ids.invitee));
  await pool.end();
});

describe("GET /api/projects/:id/sharing", () => {
  it("returns people, pending invites and generalAccess with the decrypted link for the owner", async () => {
    await db.insert(projectMembers).values({ projectId: ids.project, userId: ids.member, role: "viewer" });
    const invite = await createProjectInvite({
      projectId: ids.project,
      email: "pending@route.test",
      role: "editor",
      createdBy: ids.owner,
    });

    const response = await getSharing(req("GET"), ctx.project);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.generalAccess).toBe("link");
    expect(body.canManage).toBe(true);
    expect(body.people).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: ids.owner, role: "owner" }),
        expect.objectContaining({ userId: ids.member, role: "viewer" }),
      ]),
    );
    expect(body.invites).toHaveLength(1);
    expect(body.invites[0]).toMatchObject({ id: invite.invite.id, email: "pending@route.test" });
    expect(body.invites[0].tokenHash).toBeUndefined();
    expect(body.link).toBe(await sealedShareLink(await db.select().from(projects).where(eq(projects.id, ids.project)).then((r) => r[0]!)));
  });

  it("non-owner GET /sharing omits decrypted link", async () => {
    state.role = "viewer";
    const response = await getSharing(req("GET"), ctx.project);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.generalAccess).toBe("link");
    expect(body.canManage).toBe(false);
    expect(body.people).toBeDefined();
    expect("link" in body).toBe(false);
  });

  it("guest GET /sharing returns 403", async () => {
    state.kind = "guest";
    const response = await getSharing(req("GET"), ctx.project);
    expect(response.status).toBe(403);
  });
});

describe("owner-only sharing mutations", () => {
  it("admin without membership is denied sharing mutations", async () => {
    state.denied = true; // stands in for a global admin with no project row
    expect((await postInvite(req("POST", { email: "x@y.test", role: "editor" }), ctx.project)).status).toBe(403);
    expect((await patchSharing(req("PATCH", { generalAccess: "invited" }), ctx.project)).status).toBe(403);
    expect((await patchCollaborator(req("PATCH", { role: "editor" }), ctx.user(ids.member))).status).toBe(403);
    expect((await patchInvite(req("PATCH", { role: "viewer" }), ctx.invite(crypto.randomUUID()))).status).toBe(403);
    expect((await deleteInvite(req("DELETE"), ctx.invite(crypto.randomUUID()))).status).toBe(403);
    expect((await deleteCollaborator(req("DELETE"), ctx.user(ids.member))).status).toBe(403);
  });

  it("toggle off clears hash and ciphertext and deletes the link cookie", async () => {
    const response = await patchSharing(req("PATCH", { generalAccess: "invited" }), ctx.project);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ generalAccess: "invited", link: null });
    const [row] = await db.select().from(projects).where(eq(projects.id, ids.project));
    expect(row!.generalAccess).toBe("invited");
    expect(row!.shareTokenHash).toBeNull();
    expect(row!.shareTokenEncrypted).toBeNull();
    expect(state.cookiesDeleted).toBeGreaterThan(0);

    const on = await patchSharing(req("PATCH", { generalAccess: "link" }), ctx.project);
    expect(on.status).toBe(200);
    expect((await on.json()).link).toMatch(/^\/share\//);
    const [enabled] = await db.select().from(projects).where(eq(projects.id, ids.project));
    expect(enabled!.shareTokenHash).not.toBeNull();
    expect(enabled!.shareTokenEncrypted).not.toBeNull();
  });

  it("creates a hashed, single-use email invite and rate limits creation", async () => {
    const response = await postInvite(
      req("POST", { email: "Invited@Route.Test", role: "viewer" }),
      ctx.project,
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.url).toMatch(/^\/join\/[A-Za-z0-9_-]{43}$/);
    const token = body.url.slice("/join/".length);
    const [row] = await db.select().from(projectInvites).where(eq(projectInvites.id, body.invite.id));
    expect(row!.email).toBe("invited@route.test");
    expect(row!.role).toBe("viewer");
    expect(row!.tokenHash).toBe(hashShareToken(token));

    state.allowed = false;
    const limited = await postInvite(req("POST", { email: "x@y.test" }), ctx.project);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
  });

  it("rejects an invalid email or role", async () => {
    expect((await postInvite(req("POST", { email: "nope", role: "editor" }), ctx.project)).status).toBe(400);
    expect((await postInvite(req("POST", { email: "a@b.test", role: "owner" }), ctx.project)).status).toBe(400);
  });

  it("changes invite roles, revokes invites, changes member roles and removes members", async () => {
    const invite = await createProjectInvite({
      projectId: ids.project,
      email: "manage@route.test",
      role: "editor",
      createdBy: ids.owner,
    });
    expect((await patchInvite(req("PATCH", { role: "viewer" }), ctx.invite(invite.invite.id))).status).toBe(200);
    expect((await db.select().from(projectInvites).where(eq(projectInvites.id, invite.invite.id)))[0]!.role)
      .toBe("viewer");
    expect((await deleteInvite(req("DELETE"), ctx.invite(invite.invite.id))).status).toBe(200);
    expect((await db.select().from(projectInvites).where(eq(projectInvites.id, invite.invite.id)))[0]!.revokedAt)
      .not.toBeNull();

    await db.insert(projectMembers).values({ projectId: ids.project, userId: ids.member, role: "viewer" });
    expect((await patchCollaborator(req("PATCH", { role: "editor" }), ctx.user(ids.member))).status).toBe(200);
    expect(
      (await db.select().from(projectMembers).where(and(eq(projectMembers.projectId, ids.project), eq(projectMembers.userId, ids.member))))[0]!.role,
    ).toBe("editor");
    expect((await deleteCollaborator(req("DELETE"), ctx.user(ids.member))).status).toBe(200);
    expect(
      await db.select().from(projectMembers).where(and(eq(projectMembers.projectId, ids.project), eq(projectMembers.userId, ids.member))),
    ).toEqual([]);
  });

  it("lets a member leave but never lets the owner leave", async () => {
    await db.insert(projectMembers).values({ projectId: ids.project, userId: ids.member, role: "viewer" });
    state.role = "viewer";
    expect((await leaveProject(req("DELETE"), ctx.project)).status).toBe(200);
    expect(
      await db.select().from(projectMembers).where(and(eq(projectMembers.projectId, ids.project), eq(projectMembers.userId, ids.member))),
    ).toEqual([]);

    state.role = "owner";
    expect((await leaveProject(req("DELETE"), ctx.project)).status).toBe(403);
  });
});
