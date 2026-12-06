// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { db, pool } from "@spektrum/db";
import { documents, projects, users } from "@spektrum/db/schema";

const ids = vi.hoisted(() => ({
  owner: "share-page-owner",
  visitor: "share-page-visitor",
  project: "00000000-0000-4000-8000-000000000041",
}));

const state = vi.hoisted(() => ({
  redirects: [] as string[],
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    state.redirects.push(url);
    throw new Error(`REDIRECT:${url}`);
  },
}));

import SharePage from "./page";
import { sealedShareLink, setGeneralAccess } from "@/lib/share-tokens";

let token: string;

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
  token = (await sealedShareLink(row!))!.replace("/share/", "");
});

beforeEach(() => {
  state.redirects = [];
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
  it("redirects a valid token to the cookie redemption handler", async () => {
    expect(await visit("main.tex")).toBe(
      `/api/share/redeem?token=${encodeURIComponent(token)}&p=main.tex`,
    );
    expect(state.redirects).toHaveLength(1);
  });

  it("preserves no unsafe path in the redemption redirect", async () => {
    expect(await visit("https://evil.example/x")).toBe(
      `/api/share/redeem?token=${encodeURIComponent(token)}&p=${encodeURIComponent("https://evil.example/x")}`,
    );
    expect(await visit("//evil.example/x")).toBe(
      `/api/share/redeem?token=${encodeURIComponent(token)}&p=${encodeURIComponent("//evil.example/x")}`,
    );
  });

  it("rejects an invalid token without redirecting", async () => {
    const markup = renderToStaticMarkup(
      await SharePage({
        params: Promise.resolve({ token: "not-a-token" }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(markup).toContain("no longer valid");
    expect(state.redirects).toEqual([]);
  });
});
