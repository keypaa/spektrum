// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { db, pool } from "@spektrum/db";
import { documents, projectMembers, projects, users } from "@spektrum/db/schema";

const ids = vi.hoisted(() => ({
  owner: "share-page-owner",
  visitor: "share-page-visitor",
  project: "00000000-0000-4000-8000-000000000041",
}));

const state = vi.hoisted(() => ({
  session: null as null | { user: { id: string; email: string; role: string } },
  redirects: [] as string[],
  cookies: [] as Array<{ name: string; value: string; options: Record<string, unknown> }>,
  allowed: true,
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.5" }),
  cookies: async () => ({
    set: (name: string, value: string, options: Record<string, unknown>) => {
      state.cookies.push({ name, value, options });
    },
    get: () => undefined,
    delete: () => undefined,
  }),
}));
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
  BUDGETS: { linkRedeem: { limit: 10, windowMs: 900_000 } },
  consume: async () => ({ allowed: state.allowed, retryAfterMs: 1000 }),
}));

import SharePage from "./page";
import { sealedShareLink, setGeneralAccess } from "@/lib/share-tokens";
import { LINK_ACCESS_COOKIE, linkAccessCookieOptions, verifyLinkAccess } from "@/lib/access";
import { listAccessibleProjects } from "@/lib/projects";

let token: string;
let hash: string;

async function visit(p?: string, suppliedToken = token): Promise<string | null> {
  try {
    await SharePage({
      params: Promise.resolve({ token: suppliedToken }),
      searchParams: Promise.resolve(p === undefined ? {} : { p }),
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
    { id: ids.visitor, email: `${ids.visitor}@test.local`, name: "Visitor" },
  ]);
  await db.insert(projects).values({
    id: ids.project,
    ownerId: ids.owner,
    name: "Linked",
    generalAccess: "link",
  });
  await db.insert(documents).values({
    projectId: ids.project,
    path: "main.tex",
    kind: "tex",
    content: "hello",
  });
  await setGeneralAccess(ids.project, "link");
  const [row] = await db.select().from(projects).where(eq(projects.id, ids.project));
  hash = row!.shareTokenHash!;
  token = (await sealedShareLink(row!))!.replace("/share/", "");
});

beforeEach(() => {
  state.session = null;
  state.redirects = [];
  state.cookies = [];
  state.allowed = true;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await db.delete(users).where(eq(users.id, ids.owner));
  await db.delete(users).where(eq(users.id, ids.visitor));
  await pool.end();
});

describe("/share/[token]", () => {
  it("link access creates no project_members row and issues a user-bound cookie", async () => {
    state.session = { user: { id: ids.visitor, email: "v@test.local", role: "member" } };
    expect(await visit("main.tex")).toBe(`/u/${ids.project}?p=main.tex`);

    expect(state.cookies).toHaveLength(1);
    expect(state.cookies[0]!.name).toBe(LINK_ACCESS_COOKIE);
    expect(state.cookies[0]!.options).toEqual(linkAccessCookieOptions());
    expect(verifyLinkAccess(state.cookies[0]!.value)).toMatchObject({
      projectId: ids.project,
      tokenHash: hash,
      userId: ids.visitor,
    });
    expect(
      await db.select().from(projectMembers).where(eq(projectMembers.projectId, ids.project)),
    ).toEqual([]);
  });

  it("an anonymous visitor gets a generated guest identity (no userId claim)", async () => {
    expect(await visit()).toBe(`/u/${ids.project}?p=main.tex`);
    const claims = verifyLinkAccess(state.cookies[0]!.value);
    expect(claims).toMatchObject({ projectId: ids.project, tokenHash: hash });
    expect(claims?.userId).toBeUndefined();
    expect(
      await db.select().from(projectMembers).where(eq(projectMembers.projectId, ids.project)),
    ).toEqual([]);
  });

  it("redirects only to a relative project path", async () => {
    expect(await visit("https://evil.example/x")).toBe(`/u/${ids.project}?p=main.tex`);
    expect(await visit("//evil.example/x")).toBe(`/u/${ids.project}?p=main.tex`);
    expect(await visit("/etc/passwd")).toBe(`/u/${ids.project}?p=main.tex`);
    expect(await visit("../secret")).toBe(`/u/${ids.project}?p=main.tex`);
  });

  it("registering after guest access creates no dashboard project row", async () => {
    await visit(); // no session: anonymous guest
    const lateId = "share-page-late";
    await db.insert(users).values({ id: lateId, email: `${lateId}@test.local`, name: "Late" });
    try {
      expect(await listAccessibleProjects({ kind: "user", id: lateId, role: "member" })).toEqual([]);
      expect(
        await db.select().from(projectMembers).where(eq(projectMembers.projectId, ids.project)),
      ).toEqual([]);
    } finally {
      await db.delete(users).where(eq(users.id, lateId));
    }
  });

  it("rejects an invalid token without issuing a cookie", async () => {
    const markup = renderToStaticMarkup(await SharePage({
      params: Promise.resolve({ token: "not-a-token" }),
      searchParams: Promise.resolve({}),
    }));
    expect(markup).toContain("no longer valid");
    expect(state.cookies).toEqual([]);
    expect(state.redirects).toEqual([]);
  });
});
