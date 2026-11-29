// Share links and project invites — design §2 and decisions 2/5/10/11/23.
// A link token is 32 random bytes (base64url). Only its SHA-256 hash is used
// for lookup; the raw token is sealed with the existing envelope helper so
// "Copy link" keeps working after the dialog is reopened. The AAD binds the
// ciphertext to one project, so a sealed token cannot be replayed elsewhere.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@spektrum/db";
import { projectInvites, projectMembers, projects, users } from "@spektrum/db/schema";
import { deriveKey, openSecret, sealSecret } from "@spektrum/shared/crypto/envelope";
import { loadWebEnv } from "@spektrum/shared/env";

export type GeneralAccess = "invited" | "link";
export type InviteRole = "editor" | "viewer";
export type MemberRole = "editor" | "viewer";

export const SHARE_TOKEN_BYTES = 32;
export const PROJECT_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const ZERO_HASH = "0".repeat(64);

export type ShareTokenProject = {
  id: string;
  generalAccess: GeneralAccess;
  shareTokenHash: string | null;
  shareTokenEncrypted: string | null;
  ownerId?: string;
  name?: string;
  mainDocumentId?: string | null;
  deletedAt?: Date | null;
};

/** Hash used for the indexed, fixed-length lookup. Never store the raw token. */
export function hashShareToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Constant-time comparison of two equal-format hashes (no length oracle). */
export function hashesEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  if (x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}

/** Domain separation from the BYOK envelope (`user:<id>` AAD). */
export function shareTokenAad(projectId: string): string {
  return `project:${projectId}:share-token`;
}

let cachedSecret: string | undefined;
let cachedKey: Buffer | undefined;

function kek(): Buffer {
  const secret = loadWebEnv().llmKeyEncryptionSecret;
  if (!cachedKey || cachedSecret !== secret) {
    cachedKey = deriveKey(secret);
    cachedSecret = secret;
  }
  return cachedKey;
}

export async function createShareToken(
  projectId: string,
): Promise<{ token: string; hash: string; encrypted: string }> {
  const token = randomBytes(SHARE_TOKEN_BYTES).toString("base64url");
  return {
    token,
    hash: hashShareToken(token),
    encrypted: sealSecret(token, shareTokenAad(projectId), kek()),
  };
}

/**
 * Resolve a raw share token to its live project. The DB lookup is by hash and
 * the stored value is re-checked in constant time; a disabled link or a
 * rotated token hash stops matching immediately.
 */
export async function verifyShareToken(token: string): Promise<ShareTokenProject | null> {
  const hash = hashShareToken(token);
  const [row] = await db
    .select({
      id: projects.id,
      ownerId: projects.ownerId,
      name: projects.name,
      mainDocumentId: projects.mainDocumentId,
      generalAccess: projects.generalAccess,
      shareTokenHash: projects.shareTokenHash,
      shareTokenEncrypted: projects.shareTokenEncrypted,
      deletedAt: projects.deletedAt,
    })
    .from(projects)
    .where(eq(projects.shareTokenHash, hash))
    .limit(1);
  const matched = row && hashesEqual(row.shareTokenHash!, hash);
  if (!matched) {
    hashesEqual(hash, ZERO_HASH); // comparable work on a miss
    return null;
  }
  if (
    row!.generalAccess !== "link" ||
    row!.deletedAt ||
    !row!.shareTokenHash
  ) {
    return null;
  }
  return row!;
}

/** The owner-facing /share URL, decrypted from the stored envelope on demand. */
export async function sealedShareLink(project: ShareTokenProject): Promise<string | null> {
  if (project.generalAccess !== "link" || !project.shareTokenEncrypted) return null;
  try {
    const token = openSecret(project.shareTokenEncrypted, shareTokenAad(project.id), kek());
    return TOKEN_RE.test(token) ? `/share/${token}` : null;
  } catch {
    // Wrong key/AAD or tampered ciphertext: never surface an internal error.
    return null;
  }
}

/**
 * Toggle general access. Turning link mode on mints a fresh token; turning it
 * off clears both columns, which invalidates every outstanding link cookie on
 * the next request (the access layer compares the hash on every request).
 */
export async function setGeneralAccess(
  projectId: string,
  mode: GeneralAccess,
): Promise<{ generalAccess: GeneralAccess; link: string | null }> {
  if (mode === "link") {
    const { token, hash, encrypted } = await createShareToken(projectId);
    await db
      .update(projects)
      .set({ generalAccess: "link", shareTokenHash: hash, shareTokenEncrypted: encrypted })
      .where(eq(projects.id, projectId));
    return { generalAccess: "link", link: `/share/${token}` };
  }
  await db
    .update(projects)
    .set({ generalAccess: "invited", shareTokenHash: null, shareTokenEncrypted: null })
    .where(eq(projects.id, projectId));
  return { generalAccess: "invited", link: null };
}

export type SharingPerson = {
  userId: string;
  name: string;
  email: string;
  role: "owner" | MemberRole;
};

export type SharingState = {
  people: SharingPerson[];
  invites: Array<{
    id: string;
    email: string;
    role: InviteRole;
    expiresAt: Date;
    createdAt: Date;
  }>;
  generalAccess: GeneralAccess;
  canManage: boolean;
  /** Present only for the project owner (decision 23). */
  link?: string | null;
};

/** GET /sharing payload. The decrypted link is added only for the owner. */
export async function getSharingState(
  projectId: string,
  isOwner: boolean,
): Promise<SharingState | null> {
  const [project] = await db
    .select({
      id: projects.id,
      ownerId: projects.ownerId,
      generalAccess: projects.generalAccess,
      shareTokenHash: projects.shareTokenHash,
      shareTokenEncrypted: projects.shareTokenEncrypted,
    })
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
    .limit(1);
  if (!project) return null;

  const [owner] = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, project.ownerId))
    .limit(1);
  const members = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      role: projectMembers.role,
    })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(eq(projectMembers.projectId, projectId));

  const people: SharingPerson[] = owner
    ? [
        { userId: owner.id, name: owner.name ?? owner.email, email: owner.email, role: "owner" },
        ...members.map((m) => ({
          userId: m.id,
          name: m.name ?? m.email,
          email: m.email,
          role: m.role,
        })),
      ]
    : members.map((m) => ({
        userId: m.id,
        name: m.name ?? m.email,
        email: m.email,
        role: m.role,
      }));

  const invites = await db
    .select({
      id: projectInvites.id,
      email: projectInvites.email,
      role: projectInvites.role,
      expiresAt: projectInvites.expiresAt,
      createdAt: projectInvites.createdAt,
    })
    .from(projectInvites)
    .where(
      and(
        eq(projectInvites.projectId, projectId),
        isNull(projectInvites.acceptedAt),
        isNull(projectInvites.revokedAt),
        gt(projectInvites.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(projectInvites.createdAt));

  return {
    people,
    invites,
    generalAccess: project.generalAccess,
    canManage: isOwner,
    ...(isOwner ? { link: await sealedShareLink(project) } : {}),
  };
}

/** Create a single-use, seven-day email invite; only the hash is stored. */
export async function createProjectInvite(input: {
  projectId: string;
  email: string;
  role: InviteRole;
  createdBy: string;
  ttlMs?: number;
}): Promise<{
  invite: { id: string; email: string; role: InviteRole; expiresAt: Date; createdAt: Date };
  token: string;
  url: string;
}> {
  const token = randomBytes(SHARE_TOKEN_BYTES).toString("base64url");
  const [invite] = await db
    .insert(projectInvites)
    .values({
      projectId: input.projectId,
      email: input.email.trim().toLowerCase(),
      tokenHash: hashShareToken(token),
      role: input.role,
      createdBy: input.createdBy,
      expiresAt: new Date(Date.now() + (input.ttlMs ?? PROJECT_INVITE_TTL_MS)),
    })
    .returning({
      id: projectInvites.id,
      email: projectInvites.email,
      role: projectInvites.role,
      expiresAt: projectInvites.expiresAt,
      createdAt: projectInvites.createdAt,
    });
  return { invite: invite!, token, url: `/join/${token}` };
}

export type ProjectInviteStatus =
  | { ok: true; projectId: string; email: string; role: InviteRole }
  | { ok: false; reason: "invalid" | "revoked" | "used" | "expired" };

/** Server-side status for the /join page; never exposes the token or hash. */
export async function getProjectInviteStatus(token: string): Promise<ProjectInviteStatus> {
  const [invite] = await db
    .select()
    .from(projectInvites)
    .where(eq(projectInvites.tokenHash, hashShareToken(token)))
    .limit(1);
  if (!invite) return { ok: false, reason: "invalid" };
  if (invite.revokedAt) return { ok: false, reason: "revoked" };
  if (invite.acceptedAt) return { ok: false, reason: "used" };
  if (invite.expiresAt.getTime() <= Date.now()) return { ok: false, reason: "expired" };
  const [project] = await db
    .select({ id: projects.id, deletedAt: projects.deletedAt })
    .from(projects)
    .where(eq(projects.id, invite.projectId))
    .limit(1);
  if (!project || project.deletedAt) return { ok: false, reason: "invalid" };
  return { ok: true, projectId: invite.projectId, email: invite.email, role: invite.role };
}

export class ProjectInviteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectInviteError";
  }
}

/**
 * Consume an email invite in one conditional UPDATE. The email is checked
 * against the bound address inside the transaction, and the WHERE clause makes
 * two concurrent redemptions resolve to exactly one acceptance.
 */
export async function acceptProjectInvite(input: {
  token: string;
  userId: string;
  email: string;
}): Promise<{ projectId: string; role: InviteRole }> {
  const hash = hashShareToken(input.token);
  const email = input.email.trim().toLowerCase();
  return db.transaction(async (tx) => {
    const [invite] = await tx
      .select()
      .from(projectInvites)
      .where(eq(projectInvites.tokenHash, hash))
      .limit(1);
    if (!invite) throw new ProjectInviteError("This invite is no longer valid.");
    if (invite.revokedAt) throw new ProjectInviteError("This invite has been revoked.");
    if (invite.acceptedAt) throw new ProjectInviteError("This invite has already been used.");
    if (invite.expiresAt.getTime() <= Date.now()) throw new ProjectInviteError("This invite has expired.");
    if (invite.email.toLowerCase() !== email) {
      throw new ProjectInviteError("This invite is for a different email address.");
    }
    const [project] = await tx
      .select({ id: projects.id, ownerId: projects.ownerId, deletedAt: projects.deletedAt })
      .from(projects)
      .where(eq(projects.id, invite.projectId))
      .limit(1);
    if (!project || project.deletedAt) {
      throw new ProjectInviteError("This project is no longer available.");
    }

    const consumed = await tx.execute(sql`
      update project_invites
      set accepted_at = now(), accepted_user_id = ${input.userId}
      where id = ${invite.id}
        and accepted_at is null
        and revoked_at is null
        and expires_at > now()
      returning id`);
    if (consumed.length === 0) {
      throw new ProjectInviteError("This invite has already been used.");
    }
    if (project.ownerId !== input.userId) {
      await tx
        .insert(projectMembers)
        .values({ projectId: invite.projectId, userId: input.userId, role: invite.role })
        .onConflictDoNothing();
    }
    return { projectId: invite.projectId, role: invite.role };
  });
}

export async function updateProjectInviteRole(
  projectId: string,
  inviteId: string,
  role: InviteRole,
): Promise<boolean> {
  const [row] = await db
    .update(projectInvites)
    .set({ role })
    .where(
      and(
        eq(projectInvites.id, inviteId),
        eq(projectInvites.projectId, projectId),
        isNull(projectInvites.acceptedAt),
        isNull(projectInvites.revokedAt),
      ),
    )
    .returning({ id: projectInvites.id });
  return Boolean(row);
}

export async function revokeProjectInvite(
  projectId: string,
  inviteId: string,
): Promise<boolean> {
  const [row] = await db
    .update(projectInvites)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(projectInvites.id, inviteId),
        eq(projectInvites.projectId, projectId),
        isNull(projectInvites.acceptedAt),
      ),
    )
    .returning({ id: projectInvites.id });
  return Boolean(row);
}

export async function updateCollaboratorRole(
  projectId: string,
  userId: string,
  role: MemberRole,
): Promise<boolean> {
  const [row] = await db
    .update(projectMembers)
    .set({ role })
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)))
    .returning({ userId: projectMembers.userId });
  return Boolean(row);
}

export async function removeCollaborator(
  projectId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await db
    .delete(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)))
    .returning({ userId: projectMembers.userId });
  return Boolean(row);
}

/** Only a relative in-project path may be carried into the editor redirect. */
export function safeProjectPath(value: string | null | undefined): string | null {
  if (!value || typeof value !== "string" || value.length === 0 || value.length > 200) return null;
  if (value.startsWith("/") || value.includes("\\")) return null;
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(value)) return null; // scheme or javascript:
  const segments = value.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return null;
  return value;
}
