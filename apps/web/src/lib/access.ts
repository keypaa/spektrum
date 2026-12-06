// Project access layer — design §1 and decisions 14/15/22/23.
// resolvePrincipal is authoritative: proxy.ts only pre-filters requests.
// Role order: owner > editor > viewer. Ownership comes from projects.owner_id,
// project roles from project_members, and a valid link cookie grants editor to
// registered visitors with no membership row and to anonymous guests.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@spektrum/db";
import { projectMembers, projects, users } from "@spektrum/db/schema";
import { LINK_ACCESS_COOKIE } from "@spektrum/shared/link-access";
import { assertBanState } from "../auth/ban-state";
import { auth } from "../auth/auth";
import { ForbiddenError, UnauthorizedError } from "../auth/session";

export { LINK_ACCESS_COOKIE } from "@spektrum/shared/link-access";

export type Principal =
  | { kind: "user"; id: string; role: string }
  | { kind: "guest"; id: string; projectId: string; displayName: string; colour: string };

export type LinkClaims = {
  projectId: string;
  tokenHash: string;
  userId?: string;
  exp: number; // seconds since epoch, like the session cookie
};

export type ProjectRole = "owner" | "editor" | "viewer";

export type ProjectAccess = {
  principal: Principal;
  project: { id: string; ownerId: string };
  role: ProjectRole;
};

/** Cookie lifetime issued by the /share route; enforced again via claims.exp. */
export const LINK_ACCESS_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Stable palette for guest cursors/avatars; no user-controlled CSS values.
const GUEST_COLOURS = [
  "#e0567b",
  "#3b82f6",
  "#f59e0b",
  "#10b981",
  "#8b5cf6",
  "#06b6d4",
] as const;

const RANK: Record<ProjectRole, number> = { owner: 3, editor: 2, viewer: 1 };

/** Attributes the /share route must use when it issues the cookie. */
export function linkAccessCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    maxAge: LINK_ACCESS_MAX_AGE_SECONDS,
    path: "/",
  };
}

function secret(): string {
  const value = process.env.BETTER_AUTH_SECRET;
  if (!value) {
    throw new Error("BETTER_AUTH_SECRET is required for link access cookies");
  }
  return value;
}

function signature(payload: string): Buffer {
  return createHmac("sha256", secret()).update(payload).digest();
}

/** HMAC-signed, URL-safe cookie value. The caller sets httpOnly/SameSite/etc. */
export function signLinkAccess(claims: LinkClaims): string {
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  return `${payload}.${signature(payload).toString("base64url")}`;
}

/** null for malformed, tampered or expired cookies — never throws on input. */
export function verifyLinkAccess(value: string | undefined | null): LinkClaims | null {
  if (typeof value !== "string" || value === "") return null;
  const parts = value.split(".");
  if (parts.length !== 2) return null;
  const [payload, supplied] = parts as [string, string];
  const expected = signature(payload);
  const actual = Buffer.from(supplied, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const c = parsed as Record<string, unknown>;
  if (
    typeof c.projectId !== "string" ||
    typeof c.tokenHash !== "string" ||
    typeof c.exp !== "number" ||
    !Number.isFinite(c.exp) ||
    c.exp * 1000 <= Date.now()
  ) {
    return null;
  }
  if (c.userId !== undefined && typeof c.userId !== "string") return null;
  return c.userId === undefined
    ? { projectId: c.projectId, tokenHash: c.tokenHash, exp: c.exp }
    : { projectId: c.projectId, tokenHash: c.tokenHash, userId: c.userId, exp: c.exp };
}

function cookieValue(headers: Headers, name: string): string | undefined {
  const header = headers.get("cookie");
  if (!header) return undefined;
  for (const entry of header.split(";")) {
    const separator = entry.indexOf("=");
    if (separator === -1 || entry.slice(0, separator).trim() !== name) continue;
    const value = entry.slice(separator + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return undefined;
}

function hashMatches(claim: string, live: string | null): boolean {
  if (!live) return false;
  const a = Buffer.from(claim);
  const b = Buffer.from(live);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Verified claims from the request's link cookie (signature and expiry only).
 * Callers that need a role must still use resolvePrincipal / requireProjectAccess.
 */
export function linkClaimsFromHeaders(requestHeaders: Headers): LinkClaims | null {
  return verifyLinkAccess(cookieValue(requestHeaders, LINK_ACCESS_COOKIE));
}

/**
 * True only when verified claims match this project's current token hash.
 *
 * Link cookies issued to a signed-in visitor embed a `userId`; they belong to
 * that account alone, so a caller must supply the matching principal id. Guest
 * cookies carry no userId and are accepted only when no id is supplied.
 */
export function linkClaimsMatchProject(
  claims: LinkClaims | null,
  project: {
    id: string;
    generalAccess: "invited" | "link";
    shareTokenHash: string | null;
    deletedAt?: Date | null;
  },
  options: { userId?: string } = {},
): boolean {
  if (!claims) return false;
  if (claims.userId !== options.userId) return false;
  if (claims.projectId !== project.id) return false;
  if (project.deletedAt || project.generalAccess !== "link") return false;
  return hashMatches(claims.tokenHash, project.shareTokenHash);
}

type UserRow = { id: string; role: string; banned: boolean; banExpires: Date | null };

async function loadUser(id: string): Promise<UserRow | null> {
  if (!id) return null;
  const [row] = await db
    .select({ id: users.id, role: users.role, banned: users.banned, banExpires: users.banExpires })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  return row ?? null;
}

type LinkProjectRow = {
  id: string;
  ownerId: string;
  generalAccess: "invited" | "link";
  shareTokenHash: string | null;
  deletedAt: Date | null;
};

async function loadLinkProject(id: string): Promise<LinkProjectRow | null> {
  if (!UUID_RE.test(id)) return null;
  const [row] = await db
    .select({
      id: projects.id,
      ownerId: projects.ownerId,
      generalAccess: projects.generalAccess,
      shareTokenHash: projects.shareTokenHash,
      deletedAt: projects.deletedAt,
    })
    .from(projects)
    .where(eq(projects.id, id))
    .limit(1);
  return row ?? null;
}

async function memberRole(projectId: string, userId: string): Promise<ProjectRole | null> {
  const [row] = await db
    .select({ role: projectMembers.role })
    .from(projectMembers)
    .where(
      and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)),
    )
    .limit(1);
  return row?.role ?? null;
}

export function isGuestPrincipal(principal: Principal): principal is Extract<Principal, { kind: "guest" }> {
  return principal.kind === "guest";
}

/**
 * Resolve the request's principal. A Better Auth session wins for identity;
 * a link cookie acts as a role grant for exactly one project and only while
 * the project's share-token hash still matches (decisions 10/14/22).
 */
export async function resolvePrincipal(headers: Headers): Promise<Principal | null> {
  const session = await auth.api.getSession({ headers });
  const sessionUserId = session?.user?.id ?? null;
  const sessionUser = sessionUserId ? await loadUser(sessionUserId) : null;
  if (sessionUserId && !sessionUser) return null; // session without a user row
  if (sessionUser && !assertBanState(sessionUser, new Date()).ok) return null;

  // A stale, rotated or foreign link cookie is ignored, never fatal: a valid
  // Better Auth session still identifies the caller for every *other* project.
  const sessionPrincipal: Principal | null = sessionUser
    ? { kind: "user", id: sessionUser.id, role: sessionUser.role }
    : null;
  const rawCookie = cookieValue(headers, LINK_ACCESS_COOKIE);
  const claims = verifyLinkAccess(rawCookie);
  if (!claims) return sessionPrincipal;

  const project = await loadLinkProject(claims.projectId);
  if (
    !project ||
    project.deletedAt ||
    project.generalAccess !== "link" ||
    !hashMatches(claims.tokenHash, project.shareTokenHash)
  ) {
    return sessionPrincipal;
  }

  if (claims.userId) {
    // A userId claim belongs to exactly one account: it is useless (and must
    // not be reusable) without that account's own session. The ban check above
    // has already run for this user. A mismatch leaves the session intact but
    // grants no link role.
    if (!sessionUser || sessionUser.id !== claims.userId) return sessionPrincipal;
    return {
      kind: "user",
      id: sessionUser.id,
      role:
        sessionUser.id === project.ownerId
          ? "owner"
          : ((await memberRole(project.id, sessionUser.id)) ?? "editor"),
    };
  }

  if (sessionUser) {
    // A logged-in visitor without a membership row still gets editor from the
    // link; the owner and members keep their own, higher-precedence roles.
    return {
      kind: "user",
      id: sessionUser.id,
      role:
        sessionUser.id === project.ownerId
          ? "owner"
          : ((await memberRole(project.id, sessionUser.id)) ?? "editor"),
    };
  }

  const fingerprint = createHash("sha256").update(rawCookie!).digest("hex");
  return {
    kind: "guest",
    id: `guest-${fingerprint.slice(0, 24)}`,
    projectId: project.id,
    displayName: `Guest ${fingerprint.slice(0, 4).toUpperCase()}`,
    colour: GUEST_COLOURS[parseInt(fingerprint.slice(0, 2), 16) % GUEST_COLOURS.length]!,
  };
}

/** Role for an already-resolved principal on one project, or null if denied. */
export async function resolveRole(
  principal: Principal,
  project: { ownerId: string; id: string },
): Promise<ProjectRole | null> {
  if (isGuestPrincipal(principal)) {
    if (principal.projectId !== project.id) return null;
    const row = await loadLinkProject(project.id);
    if (!row || row.deletedAt || row.generalAccess !== "link" || !row.shareTokenHash) {
      return null;
    }
    return "editor";
  }
  if (project.ownerId === principal.id) return "owner";
  const role = await memberRole(project.id, principal.id);
  if (role) return role;
  // "editor" here can only have come from a valid link cookie (Better Auth's
  // global roles are owner/admin/member). Global roles never bypass projects.
  return principal.role === "editor" ? "editor" : null;
}

/** Throw UnauthorizedError/ForbiddenError unless the role requirement holds. */
export async function requireProjectAccess(
  principal: Principal | null,
  projectId: string,
  needed: ProjectRole,
): Promise<ProjectAccess> {
  if (!principal) throw new UnauthorizedError();
  if (!UUID_RE.test(projectId)) throw new ForbiddenError("project");
  const [row] = await db
    .select({ id: projects.id, ownerId: projects.ownerId, deletedAt: projects.deletedAt })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!row || row.deletedAt) throw new ForbiddenError("project");
  const role = await resolveRole(principal, { id: row.id, ownerId: row.ownerId });
  // No role at all means the project is invisible to this principal: answer
  // 404 ("project") so its existence is never confirmed. A principal who does
  // have a role but needs a higher one gets a real 403 ("project_access").
  if (!role) throw new ForbiddenError("project");
  if (RANK[role] < RANK[needed]) throw new ForbiddenError("project_access");
  return { principal, project: { id: row.id, ownerId: row.ownerId }, role };
}

/**
 * Decision 23: /sharing and the Invite button are for the owner or an actual
 * project member. A link holder (guest or registered non-member) is denied.
 */
export async function requireProjectSharingAccess(
  principal: Principal | null,
  projectId: string,
): Promise<ProjectAccess> {
  if (!principal || isGuestPrincipal(principal)) throw new ForbiddenError("sharing");
  const access = await requireProjectAccess(principal, projectId, "viewer");
  if (access.role === "owner" || (await memberRole(projectId, principal.id))) {
    return access;
  }
  throw new ForbiddenError("sharing");
}

/** Non-throwing variant for callers that need a boolean. */
export async function canAccessProject(
  principal: Principal | null,
  projectId: string,
  needed: ProjectRole,
): Promise<boolean> {
  try {
    await requireProjectAccess(principal, projectId, needed);
    return true;
  } catch (e) {
    if (e instanceof UnauthorizedError || e instanceof ForbiddenError) return false;
    throw e;
  }
}
