// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { and, eq } from "drizzle-orm";
import { db, pool } from "@spektrum/db";
import { documents, projectInvites, projectMembers, projects, users } from "@spektrum/db/schema";
import { hashShareToken } from "@/lib/share-tokens";

const ids = vi.hoisted(() => ({
  owner: "join-page-owner",
  acceptor: "join-page-acceptor",
  outsider: "join-page-outsider",
  project: "00000000-0000-4000-8000-000000000042",
}));

const state = vi.hoisted(() => ({
  session: null as null | { user: { id: string; email: string; role: string } },
  redirects: [] as string[],
  allowed: true,
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    state.redirects.push(url);
    throw new Error(`REDIRECT:${url}`);
  },
}));
vi.mock("@/auth/auth", () => ({
  auth: { api: { getSession: async () => state.session } },
}));
vi.mock("@spektrum/shared/rate-limit", () => ({
  BUDGETS: {
    linkRedeem: { limit: 10, windowMs: 900_000 },
    signup: { limit: 3, windowMs: 900_000 },
  },
  consume: async () => ({ allowed: state.allowed, retryAfterMs: 1000 }),
  // auth.ts needs this to construct the real Better Auth instance; a
  // stateless stub keeps signup rate limiting out of this behavioural test.
  redisSecondaryStorage: () => ({
    get: async () => null,
    set: async () => undefined,
    delete: async () => undefined,
    getAndDelete: async () => null,
  }),
}));

import JoinPage from "./page";
import { createProjectInvite } from "@/lib/share-tokens";

let token: string;
let inviteId: string;
let email: string;

async function visit(suppliedToken = token): Promise<string | null> {
  try {
    await JoinPage({
      params: Promise.resolve({ token: suppliedToken }),
      searchParams: Promise.resolve({}),
    });
    return null;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (message.startsWith("REDIRECT:")) return message.slice("REDIRECT:".length);
    throw e;
  }
}

beforeAll(async () => {
  await db.insert(users).values([
    { id: ids.owner, email: `${ids.owner}@test.local`, name: "Owner", role: "owner" },
    { id: ids.acceptor, email: `${ids.acceptor}@test.local`, name: "Acceptor" },
    { id: ids.outsider, email: `${ids.outsider}@test.local`, name: "Outsider" },
  ]);
  await db.insert(projects).values({ id: ids.project, ownerId: ids.owner, name: "Invited" });
  await db.insert(documents).values({
    projectId: ids.project,
    path: "main.tex",
    kind: "tex",
    content: "hello",
  });
  email = `${ids.acceptor}@test.local`;
  const invite = await createProjectInvite({
    projectId: ids.project,
    email,
    role: "editor",
    createdBy: ids.owner,
  });
  token = invite.token;
  inviteId = invite.invite.id;
});

beforeEach(() => {
  state.session = null;
  state.redirects = [];
  state.allowed = true;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await db.delete(users).where(eq(users.id, ids.owner));
  await db.delete(users).where(eq(users.id, ids.acceptor));
  await db.delete(users).where(eq(users.id, ids.outsider));
  await pool.end();
});

async function inviteRow() {
  const [row] = await db.select().from(projectInvites).where(eq(projectInvites.id, inviteId));
  return row!;
}

describe("/join/[token]", () => {
  it("requires a session and redirects with a relative from value", async () => {
    expect(await visit()).toBe(`/login?from=${encodeURIComponent(`/join/${token}`)}`);
    expect((await inviteRow()).acceptedAt).toBeNull();
    expect(
      await db.select().from(projectMembers).where(eq(projectMembers.projectId, ids.project)),
    ).toEqual([]);
  });

  it("email invite requires matching authenticated email", async () => {
    state.session = {
      user: { id: ids.outsider, email: `${ids.outsider}@test.local`, role: "member" },
    };
    const markup = renderToStaticMarkup(await JoinPage({
      params: Promise.resolve({ token }),
      searchParams: Promise.resolve({}),
    }));
    expect(markup).toContain("different email");
    expect((await inviteRow()).acceptedAt).toBeNull();
    expect(state.redirects).toEqual([]);
    expect(
      await db
        .select()
        .from(projectMembers)
        .where(and(eq(projectMembers.projectId, ids.project), eq(projectMembers.userId, ids.outsider))),
    ).toEqual([]);
  });

  it("a matching session consumes the invite once and joins the project", async () => {
    state.session = { user: { id: ids.acceptor, email, role: "member" } };
    expect(await visit()).toBe(`/u/${ids.project}?p=main.tex`);
    expect((await inviteRow()).acceptedAt).not.toBeNull();
    expect((await inviteRow()).acceptedUserId).toBe(ids.acceptor);
    expect(
      await db
        .select()
        .from(projectMembers)
        .where(and(eq(projectMembers.projectId, ids.project), eq(projectMembers.userId, ids.acceptor))),
    ).toMatchObject([{ role: "editor" }]);

    const markup = renderToStaticMarkup(await JoinPage({
      params: Promise.resolve({ token }),
      searchParams: Promise.resolve({}),
    }));
    expect(markup).toContain("already been used");
  });

  it("an unknown token is rejected", async () => {
    state.session = { user: { id: ids.acceptor, email, role: "member" } };
    const markup = renderToStaticMarkup(await JoinPage({
      params: Promise.resolve({ token: hashShareToken("bogus") }),
      searchParams: Promise.resolve({}),
    }));
    expect(markup).toContain("no longer valid");
    expect(state.redirects).toEqual([]);
  });

  it("invitee signs up with bound email then joins", async () => {
    const newEmail = "join-signup-" + crypto.randomUUID() + "@test.local";
    const strangerEmail = "join-stranger-" + crypto.randomUUID() + "@test.local";
    const invite = await createProjectInvite({
      projectId: ids.project,
      email: newEmail,
      role: "editor",
      createdBy: ids.owner,
    });

    // Use the REAL Better Auth API: its databaseHooks.user.create.before hook
    // runs the real assertSignupAllowed + hasValidInvite, so this exercises
    // the signup gate rather than a hand-inserted user row. Public signup is
    // off, only the invite's bound address is admitted.
    vi.stubEnv("ALLOW_PUBLIC_SIGNUP", "false");
    const { auth: realAuth } = await vi.importActual<typeof import("@/auth/auth")>(
      "@/auth/auth",
    );
    const password = "correct horse battery staple";
    await expect(
      realAuth.api.signUpEmail({
        body: { email: strangerEmail, password, name: "Stranger" },
      }),
    ).rejects.toThrow(/invite_required/);

    const signedUp = await realAuth.api.signUpEmail({
      body: { email: newEmail, password, name: "Fresh Invitee" },
    });
    expect(signedUp).toBeTruthy();
    const [created] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, newEmail))
      .limit(1);
    const newUserId = created!.id;

    try {
      state.session = {
        user: { id: newUserId, email: newEmail, role: "member" },
      };
      expect(await visit(invite.token)).toBe(
        "/u/" + ids.project + "?p=main.tex",
      );

      const [row] = await db
        .select()
        .from(projectInvites)
        .where(eq(projectInvites.id, invite.invite.id));
      expect(row!.acceptedAt).not.toBeNull();
      expect(row!.acceptedUserId).toBe(newUserId);
      expect(
        await db
          .select()
          .from(projectMembers)
          .where(
            and(
              eq(projectMembers.projectId, ids.project),
              eq(projectMembers.userId, newUserId),
            ),
          ),
      ).toMatchObject([{ role: "editor" }]);
    } finally {
      await db.delete(projectMembers).where(eq(projectMembers.userId, newUserId));
      await db.delete(users).where(eq(users.id, newUserId));
      await db.delete(projectInvites).where(eq(projectInvites.id, invite.invite.id));
    }
  });

});
