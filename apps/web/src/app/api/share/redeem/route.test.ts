// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { db, pool } from "@spektrum/db";
import { documents, projects, users } from "@spektrum/db/schema";

const ids = vi.hoisted(() => ({
  owner: "redeem-owner",
  visitor: "redeem-visitor",
  project: "00000000-0000-4000-8000-000000000042",
}));

const state = vi.hoisted(() => ({
  session: null as null | { user: { id: string; email: string; role: string } },
}));

vi.mock("@/auth/auth", () => ({
  auth: { api: { getSession: async () => state.session } },
}));

import { GET } from "./route";
import { sealedShareLink, setGeneralAccess } from "@/lib/share-tokens";
import { LINK_ACCESS_COOKIE, verifyLinkAccess } from "@/lib/access";

let token: string;

function request(p?: string): NextRequest {
  const url = new URL("https://spektrum.example/api/share/redeem");
  url.searchParams.set("token", token);
  if (p) url.searchParams.set("p", p);
  return new NextRequest(url, { headers: { "x-forwarded-for": "203.0.113.9" } });
}

beforeAll(async () => {
  await db.insert(users).values([
    { id: ids.owner, email: `${ids.owner}@test.local`, name: "Owner", role: "owner" },
    { id: ids.visitor, email: `${ids.visitor}@test.local`, name: "Visitor" },
  ]);
  await db.insert(projects).values({
    id: ids.project,
    ownerId: ids.owner,
    name: "Redeem",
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

afterAll(async () => {
  await db.delete(users).where(eq(users.id, ids.owner));
  await db.delete(users).where(eq(users.id, ids.visitor));
  await pool.end();
});

describe("/api/share/redeem", () => {
  it("sets the link cookie and redirects for a signed-in visitor", async () => {
    state.session = { user: { id: ids.visitor, email: "v@test.local", role: "member" } };
    const res = await GET(request("main.tex"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`https://spektrum.example/u/${ids.project}?p=main.tex`);
    const cookie = res.headers.get("set-cookie");
    expect(cookie).toContain(`${LINK_ACCESS_COOKIE}=`);
    const value = cookie!.split(";")[0]!.split("=").slice(1).join("=");
    expect(verifyLinkAccess(decodeURIComponent(value))).toMatchObject({
      projectId: ids.project,
      userId: ids.visitor,
    });
  });

  it("sets a guest cookie for an anonymous visitor", async () => {
    state.session = null;
    const res = await GET(request());
    expect(res.status).toBe(307);
    expect(res.headers.get("set-cookie")).toContain(`${LINK_ACCESS_COOKIE}=`);
  });

  it("rejects a bad token without a cookie", async () => {
    const url = new URL("https://spektrum.example/api/share/redeem");
    url.searchParams.set("token", "bad");
    const res = await GET(new NextRequest(url));
    expect(res.status).toBe(400);
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
