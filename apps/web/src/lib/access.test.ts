import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db, pool } from "@spektrum/db";
import { projectMembers, projects, users } from "@spektrum/db/schema";
import { ForbiddenError, UnauthorizedError } from "../auth/session";

// The Better Auth instance is deliberately replaced: these tests exercise the
// access layer's decisions, not Better Auth's own cookie/session machinery.
const getSessionMock = vi.hoisted(() =>
  vi.fn(async (_args: { headers: Headers }) => null as { user: { id: string; role: string } } | null),
);
vi.mock("../auth/auth", () => ({ auth: { api: { getSession: getSessionMock } } }));

import {
  canAccessProject,
  isGuestPrincipal,
  type LinkClaims,
  LINK_ACCESS_COOKIE,
  linkAccessCookieOptions,
  requireProjectAccess,
  requireProjectSharingAccess,
  resolvePrincipal,
  resolveRole,
  signLinkAccess,
  verifyLinkAccess,
} from "./access";

const OWNER = `access-owner-${crypto.randomUUID()}`;
const MEMBER = `access-member-${crypto.randomUUID()}`;
const BANNED = `access-banned-${crypto.randomUUID()}`;
const STRANGER = `access-stranger-${crypto.randomUUID()}`;
const TOKEN = "a-share-token-the-guest-followed";
const HASH = createHash("sha256").update(TOKEN).digest("hex");
const NEW_HASH = createHash("sha256").update("rotated-token").digest("hex");
const EXP = Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60;
let projectId: string;

function claims(userId?: string, tokenHash = HASH): LinkClaims {
  return userId
    ? { projectId, tokenHash, userId, exp: EXP }
    : { projectId, tokenHash, exp: EXP };
}

function requestHeaders(cookie?: string): Headers {
  return new Headers(cookie ? { cookie } : {});
}

function cookieFor(value: LinkClaims): string {
  return `${LINK_ACCESS_COOKIE}=${signLinkAccess(value)}`;
}

beforeAll(async () => {
  for (const [id, email, extra] of [
    [OWNER, `${OWNER}@test.local`, { role: "owner" }],
    [MEMBER, `${MEMBER}@test.local`, {}],
    [BANNED, `${BANNED}@test.local`, { banned: true, banExpires: null }],
    [STRANGER, `${STRANGER}@test.local`, {}],
  ] as const) {
    await db.insert(users).values({ id, email, name: id, ...extra });
  }
  const [row] = await db
    .insert(projects)
    .values({ ownerId: OWNER, name: "Shared", generalAccess: "link", shareTokenHash: HASH })
    .returning({ id: projects.id });
  projectId = row!.id;
  await db.insert(projectMembers).values({ projectId, userId: MEMBER, role: "viewer" });
});

afterEach(() => {
  getSessionMock.mockReset();
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await db.delete(users).where(inArray(users.id, [OWNER, MEMBER, BANNED, STRANGER]));
  await pool.end();
});

describe("resolvePrincipal / resolveRole role precedence", () => {
  it("owner wins over a link cookie", async () => {
    getSessionMock.mockResolvedValue({ user: { id: OWNER, role: "owner" } });
    const principal = await resolvePrincipal(requestHeaders(cookieFor(claims(OWNER))));

    expect(principal).toEqual({ kind: "user", id: OWNER, role: "owner" });
    expect(await resolveRole(principal!, { id: projectId, ownerId: OWNER })).toBe("owner");
    expect((await requireProjectAccess(principal, projectId, "owner")).role).toBe("owner");
  });

  it("a viewer member stays a viewer with a link cookie", async () => {
    getSessionMock.mockResolvedValue({ user: { id: MEMBER, role: "member" } });
    const principal = await resolvePrincipal(requestHeaders(cookieFor(claims(MEMBER))));

    expect(principal).toEqual({ kind: "user", id: MEMBER, role: "viewer" });
    expect(await resolveRole(principal!, { id: projectId, ownerId: OWNER })).toBe("viewer");
    await expect(requireProjectAccess(principal, projectId, "editor")).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it("an unregistered link holder gets editor", async () => {
    getSessionMock.mockResolvedValue(null);
    const principal = await resolvePrincipal(requestHeaders(cookieFor(claims())));

    expect(principal?.kind).toBe("guest");
    expect(isGuestPrincipal(principal!)).toBe(true);
    expect(await resolveRole(principal!, { id: projectId, ownerId: OWNER })).toBe("editor");
    expect((await requireProjectAccess(principal, projectId, "editor")).role).toBe("editor");
  });

  it("a registered visitor without a membership row gets editor from the link", async () => {
    getSessionMock.mockResolvedValue({ user: { id: STRANGER, role: "member" } });
    const principal = await resolvePrincipal(requestHeaders(cookieFor(claims(STRANGER))));

    expect(principal).toEqual({ kind: "user", id: STRANGER, role: "editor" });
    expect(await resolveRole(principal!, { id: projectId, ownerId: OWNER })).toBe("editor");
  });

  it("a userId claim for another account is ignored, keeping the session user", async () => {
    getSessionMock.mockResolvedValue({ user: { id: STRANGER, role: "member" } });
    expect(await resolvePrincipal(requestHeaders(cookieFor(claims(MEMBER))))).toEqual({
      kind: "user",
      id: STRANGER,
      role: "member",
    });

    // Without a session there is no identity to fall back to.
    getSessionMock.mockResolvedValue(null);
    expect(await resolvePrincipal(requestHeaders(cookieFor(claims(MEMBER))))).toBeNull();
  });

  it("a stale link cookie never signs a signed-in user out", async () => {
    getSessionMock.mockResolvedValue({ user: { id: STRANGER, role: "member" } });
    const sessionPrincipal = { kind: "user" as const, id: STRANGER, role: "member" };

    expect(
      await resolvePrincipal(requestHeaders(cookieFor(claims(undefined, NEW_HASH)))),
    ).toEqual(sessionPrincipal);
    expect(
      await resolvePrincipal(
        requestHeaders(cookieFor({ ...claims(STRANGER), projectId: crypto.randomUUID() })),
      ),
    ).toEqual(sessionPrincipal);

    await db
      .update(projects)
      .set({ generalAccess: "invited" })
      .where(eq(projects.id, projectId));
    try {
      expect(await resolvePrincipal(requestHeaders(cookieFor(claims(STRANGER))))).toEqual(
        sessionPrincipal,
      );
    } finally {
      await db.update(projects).set({ generalAccess: "link" }).where(eq(projects.id, projectId));
    }
  });

  it("a banned user with a link cookie is denied", async () => {
    getSessionMock.mockResolvedValue({ user: { id: BANNED, role: "member" } });
    expect(await resolvePrincipal(requestHeaders(cookieFor(claims(BANNED))))).toBeNull();

    // No session cookie does not rescue a banned userId claim.
    getSessionMock.mockResolvedValue(null);
    expect(await resolvePrincipal(requestHeaders(cookieFor(claims(BANNED))))).toBeNull();
    expect(await db.select().from(projectMembers).where(and(eq(projectMembers.userId, BANNED)))).toEqual([]);
  });

  it("a guest with a link cookie is denied /sharing", async () => {
    getSessionMock.mockResolvedValue(null);
    const principal = await resolvePrincipal(requestHeaders(cookieFor(claims())));

    await expect(requireProjectSharingAccess(principal, projectId)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(requireProjectAccess(principal, projectId, "owner")).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it("a registered non-member link visitor is denied /sharing", async () => {
    getSessionMock.mockResolvedValue({ user: { id: STRANGER, role: "member" } });
    const principal = await resolvePrincipal(requestHeaders(cookieFor(claims(STRANGER))));

    await expect(requireProjectSharingAccess(principal, projectId)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it("rotated token invalidates an old cookie", async () => {
    await db.update(projects).set({ shareTokenHash: NEW_HASH }).where(eq(projects.id, projectId));
    getSessionMock.mockResolvedValue(null);
    try {
      expect(await resolvePrincipal(requestHeaders(cookieFor(claims())))).toBeNull();
      // A freshly issued cookie for the rotated token still works.
      expect(
        await resolvePrincipal(requestHeaders(cookieFor(claims(undefined, NEW_HASH)))),
      ).not.toBeNull();
    } finally {
      await db.update(projects).set({ shareTokenHash: HASH }).where(eq(projects.id, projectId));
    }
  });

  it("a missing principal is unauthorized, not forbidden", async () => {
    await expect(requireProjectAccess(null, projectId, "viewer")).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
    expect(await canAccessProject(null, projectId, "viewer")).toBe(false);
  });

  it("treats a principal with no role as no access (404), not a role denial (403)", async () => {
    getSessionMock.mockResolvedValue({ user: { id: STRANGER, role: "member" } });
    const stranger = await resolvePrincipal(requestHeaders());
    const noAccess = await requireProjectAccess(stranger, projectId, "viewer").catch(
      (e: unknown) => e,
    );
    expect(noAccess).toBeInstanceOf(ForbiddenError);
    expect((noAccess as Error).message).toBe("project");

    getSessionMock.mockResolvedValue({ user: { id: MEMBER, role: "member" } });
    const viewer = await resolvePrincipal(requestHeaders());
    const tooLow = await requireProjectAccess(viewer, projectId, "editor").catch(
      (e: unknown) => e,
    );
    expect(tooLow).toBeInstanceOf(ForbiddenError);
    expect((tooLow as Error).message).toBe("project_access");
  });

  it("canAccessProject reports membership roles", async () => {
    expect(await canAccessProject({ kind: "user", id: OWNER, role: "owner" }, projectId, "owner")).toBe(true);
    expect(await canAccessProject({ kind: "user", id: MEMBER, role: "member" }, projectId, "editor")).toBe(false);
    expect(await canAccessProject({ kind: "user", id: MEMBER, role: "member" }, projectId, "viewer")).toBe(true);
  });

  it("invited-only projects reject link cookies", async () => {
    await db
      .update(projects)
      .set({ generalAccess: "invited" })
      .where(eq(projects.id, projectId));
    getSessionMock.mockResolvedValue(null);
    try {
      expect(await resolvePrincipal(requestHeaders(cookieFor(claims())))).toBeNull();
    } finally {
      await db.update(projects).set({ generalAccess: "link" }).where(eq(projects.id, projectId));
    }
  });
});

describe("link access cookie", () => {
  it("uses httpOnly, SameSite=Lax, 7-day attributes and secure in production", () => {
    expect(linkAccessCookieOptions()).toEqual({
      httpOnly: true,
      sameSite: "lax",
      secure: false,
      maxAge: 7 * 24 * 60 * 60,
      path: "/",
    });
    vi.stubEnv("NODE_ENV", "production");
    expect(linkAccessCookieOptions().secure).toBe(true);
  });

  it("round-trips every claim, including the optional userId", () => {
    expect(verifyLinkAccess(signLinkAccess(claims()))).toEqual(claims());
    expect(verifyLinkAccess(signLinkAccess(claims(MEMBER)))).toEqual(claims(MEMBER));
  });

  it("rejects a tampered payload or signature", () => {
    const value = signLinkAccess(claims());
    const [payload, signature] = value.split(".");
    expect(verifyLinkAccess(`${payload!.slice(0, -2)}xx.${signature}`)).toBeNull();
    expect(verifyLinkAccess(`${payload}.${signature!.slice(0, -2)}xx`)).toBeNull();
    expect(verifyLinkAccess("garbage")).toBeNull();
    expect(verifyLinkAccess("")).toBeNull();
  });

  it("rejects an expired claim", () => {
    const expired: LinkClaims = { projectId, tokenHash: HASH, exp: Math.floor(Date.now() / 1000) - 1 };
    expect(verifyLinkAccess(signLinkAccess(expired))).toBeNull();
  });
});
