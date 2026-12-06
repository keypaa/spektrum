// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db, pool } from "@spektrum/db";
import { documents, projectInvites, projectMembers, projects, users } from "@spektrum/db/schema";
import { deriveKey, openSecret } from "@spektrum/shared/crypto/envelope";
import { loadWebEnv } from "@spektrum/shared/env";

const getSessionMock = vi.hoisted(() =>
  vi.fn(async () => null as { user: { id: string; role: string } } | null),
);
vi.mock("@/auth/auth", () => ({ auth: { api: { getSession: getSessionMock } } }));

import {
  acceptProjectInvite,
  createProjectInvite,
  createShareToken,
  getProjectInviteStatus,
  hashesEqual,
  hashShareToken,
  ProjectInviteError,
  sealedShareLink,
  setGeneralAccess,
  verifyShareToken,
} from "./share-tokens";
import {
  LINK_ACCESS_COOKIE,
  linkClaimsMatchProject,
  resolvePrincipal,
  signLinkAccess,
  verifyLinkAccess,
} from "./access";
import { listAccessibleProjects } from "./projects";

const run = crypto.randomUUID().slice(0, 8);
const OWNER = `share-owner-${run}`;
const ACCEPTOR = `share-acceptor-${run}`;
const LATE = `share-late-${run}`;
let projectId: string;
let token: string;
let hash: string;

const exp = () => Math.floor(Date.now() / 1000) + 3600;

async function liveProject() {
  const [row] = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
  return row!;
}

beforeAll(async () => {
  await db.insert(users).values([
    { id: OWNER, email: `${OWNER}@test.local`, name: "Owner", role: "owner" },
    { id: ACCEPTOR, email: `${ACCEPTOR}@test.local`, name: "Acceptor" },
    { id: LATE, email: `${LATE}@test.local`, name: "Late" },
  ]);
  const [project] = await db
    .insert(projects)
    .values({ ownerId: OWNER, name: "Shared" })
    .returning({ id: projects.id });
  projectId = project!.id;
  const [doc] = await db
    .insert(documents)
    .values({ projectId, path: "main.tex", kind: "tex", content: "hello" })
    .returning({ id: documents.id });
  await db.update(projects).set({ mainDocumentId: doc!.id }).where(eq(projects.id, projectId));
});

beforeEach(async () => {
  await setGeneralAccess(projectId, "link");
  const row = await liveProject();
  hash = row.shareTokenHash!;
  token = (await sealedShareLink(row))!.replace("/share/", "");
});

afterEach(() => {
  getSessionMock.mockReset();
  vi.unstubAllEnvs();
});

afterAll(async () => {
  // Cascades projects, members and project invites.
  await db.delete(users).where(inArray(users.id, [OWNER, ACCEPTOR, LATE]));
  await pool.end();
});

describe("share token hashing and lookup", () => {
  it("token hash lookup is constant time", async () => {
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 random bytes, base64url
    expect(hashShareToken(token)).toBe(createHash("sha256").update(token).digest("hex"));
    expect(hashShareToken(token)).toBe(hash);
    expect((await verifyShareToken(token))?.id).toBe(projectId);

    const wrong = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
    expect(await verifyShareToken(wrong)).toBeNull();
    expect(hashesEqual(hash, hash)).toBe(true);
    expect(hashesEqual(hash, hash.slice(0, 10))).toBe(false);
    expect(hashesEqual(hash, hashShareToken("another token"))).toBe(false);
  });

  it("raw token round-trips through the envelope with the derived key and AAD", async () => {
    const created = await createShareToken(projectId);
    const key = deriveKey(loadWebEnv().llmKeyEncryptionSecret);
    expect(created.hash).toBe(createHash("sha256").update(created.token).digest("hex"));
    expect(
      openSecret(created.encrypted, `project:${projectId}:share-token`, key),
    ).toBe(created.token);
    expect(() =>
      openSecret(created.encrypted, `project:${projectId}:other-aad`, key),
    ).toThrow(/authentication failed/i);
    expect(
      await sealedShareLink({
        id: projectId,
        generalAccess: "link",
        shareTokenHash: created.hash,
        shareTokenEncrypted: created.encrypted,
      }),
    ).toBe(`/share/${created.token}`);
    expect(
      await sealedShareLink({ id: projectId, generalAccess: "invited", shareTokenHash: null, shareTokenEncrypted: null }),
    ).toBeNull();
    expect(
      await sealedShareLink({ id: projectId, generalAccess: "link", shareTokenHash: hash, shareTokenEncrypted: null }),
    ).toBeNull();
  });

  it("toggling link mode off clears hash and ciphertext and invalidates cookies", async () => {
    const claims = { projectId, tokenHash: hash, exp: exp() };
    const cookie = signLinkAccess(claims);
    expect(verifyLinkAccess(cookie)).toEqual(claims);

    const result = await setGeneralAccess(projectId, "invited");
    const row = await liveProject();
    expect(result.generalAccess).toBe("invited");
    expect(result.link).toBeNull();
    expect(row.generalAccess).toBe("invited");
    expect(row.shareTokenHash).toBeNull();
    expect(row.shareTokenEncrypted).toBeNull();
    expect(linkClaimsMatchProject(verifyLinkAccess(cookie), row)).toBe(false);
    expect(await verifyShareToken(token)).toBeNull();

    getSessionMock.mockResolvedValue(null);
    expect(
      await resolvePrincipal(new Headers({ cookie: `${LINK_ACCESS_COOKIE}=${cookie}` })),
    ).toBeNull();
  });

  it("re-enabling link mode rotates the token", async () => {
    const first = token;
    await setGeneralAccess(projectId, "link");
    const second = (await sealedShareLink(await liveProject()))!.replace("/share/", "");
    expect(second).not.toBe(first);
    expect(await verifyShareToken(first)).toBeNull();
    expect((await verifyShareToken(second))?.id).toBe(projectId);
  });
});

describe("link visitors never become members", () => {
  it("registering after guest access creates no dashboard project row", async () => {
    // A guest followed the link: no project_members row is created.
    expect(
      await db.select().from(projectMembers).where(eq(projectMembers.projectId, projectId)),
    ).toEqual([]);
    expect(await listAccessibleProjects({ kind: "user", id: LATE, role: "member" })).toEqual([]);

    // After registering, the leftover link cookie grants editor on that one
    // project but still adds no dashboard row (decision 5).
    getSessionMock.mockResolvedValue({ user: { id: LATE, role: "member" } });
    const principal = await resolvePrincipal(
      new Headers({
        cookie: `${LINK_ACCESS_COOKIE}=${signLinkAccess({ projectId, tokenHash: hash, exp: exp() })}`,
      }),
    );
    expect(principal).toEqual({ kind: "user", id: LATE, role: "editor" });
    expect(await listAccessibleProjects(principal!)).toEqual([]);
    expect(
      await db.select().from(projectMembers).where(eq(projectMembers.projectId, projectId)),
    ).toEqual([]);
  });
});

describe("project invites", () => {
  it("two concurrent invite redemptions create exactly one acceptance", async () => {
    const email = `race-${run}@invite.test`;
    const invite = await createProjectInvite({
      projectId,
      email,
      role: "editor",
      createdBy: OWNER,
    });
    const results = await Promise.allSettled([
      acceptProjectInvite({ token: invite.token, userId: ACCEPTOR, email }),
      acceptProjectInvite({ token: invite.token, userId: ACCEPTOR, email }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);

    const [row] = await db.select().from(projectInvites).where(eq(projectInvites.id, invite.invite.id));
    expect(row!.acceptedAt).not.toBeNull();
    expect(row!.acceptedUserId).toBe(ACCEPTOR);
    expect(
      await db
        .select()
        .from(projectMembers)
        .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, ACCEPTOR))),
    ).toHaveLength(1);
  });

  it("email invite requires matching authenticated email", async () => {
    const email = `bound-${run}@invite.test`;
    const invite = await createProjectInvite({ projectId, email, role: "viewer", createdBy: OWNER });
    expect(invite.url).toBe(`/join/${invite.token}`);
    expect((await db.select().from(projectInvites).where(eq(projectInvites.id, invite.invite.id)))[0]!.tokenHash)
      .toBe(hashShareToken(invite.token));

    await expect(
      acceptProjectInvite({ token: invite.token, userId: ACCEPTOR, email: "wrong@example.com" }),
    ).rejects.toBeInstanceOf(ProjectInviteError);
    expect((await db.select().from(projectInvites).where(eq(projectInvites.id, invite.invite.id)))[0]!.acceptedAt)
      .toBeNull();
    expect(await getProjectInviteStatus(invite.token)).toMatchObject({ ok: true, email });

    await expect(
      acceptProjectInvite({ token: invite.token, userId: ACCEPTOR, email: email.toUpperCase() }),
    ).resolves.toEqual({ projectId, role: "viewer" });
    await expect(
      acceptProjectInvite({ token: invite.token, userId: ACCEPTOR, email }),
    ).rejects.toBeInstanceOf(ProjectInviteError);
  });
});
