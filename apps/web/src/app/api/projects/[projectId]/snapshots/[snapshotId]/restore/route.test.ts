// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@spektrum/db";
import { documents, projectMembers, projects, snapshots, users } from "@spektrum/db/schema";
import { loadWebEnv } from "@spektrum/shared/env";

const ids = vi.hoisted(() => ({
  owner: "restore-owner",
  viewer: "restore-viewer",
  stranger: "restore-stranger",
}));

const mocks = vi.hoisted(() => ({
  session: null as null | { user: { id: string; email: string; role: string } },
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/auth/auth", () => ({
  auth: { api: { getSession: async () => mocks.session } },
}));

import { POST } from "./route";

const origin = loadWebEnv().authUrl;
let projectId: string;
let documentId: string;
let snapshotId: string;
let batchId: string;

function signIn(id: string): void {
  mocks.session = { user: { id, email: `${id}@test.local`, role: "member" } };
}

const req = () =>
  new Request("http://localhost:3000/restore", {
    method: "POST",
    headers: { origin },
  }) as never;
const ctx = () => ({
  params: Promise.resolve({ projectId, snapshotId }),
}) as never;

const content = async (): Promise<string> => {
  const [row] = await db
    .select({ content: documents.content })
    .from(documents)
    .where(eq(documents.id, documentId));
  return row?.content ?? "";
};

beforeAll(async () => {
  await db.insert(users).values([
    { id: ids.owner, email: `${ids.owner}@test.local`, name: "Owner", role: "owner" },
    { id: ids.viewer, email: `${ids.viewer}@test.local`, name: "Viewer" },
    { id: ids.stranger, email: `${ids.stranger}@test.local`, name: "Stranger" },
  ]);
  const [project] = await db
    .insert(projects)
    .values({ ownerId: ids.owner, name: "Restore" })
    .returning({ id: projects.id });
  projectId = project!.id;
  const [doc] = await db
    .insert(documents)
    .values({ projectId, path: "main.tex", kind: "tex", content: "current" })
    .returning({ id: documents.id });
  documentId = doc!.id;
  await db.insert(projectMembers).values({ projectId, userId: ids.viewer, role: "viewer" });
  batchId = crypto.randomUUID();
  const [snapshot] = await db
    .insert(snapshots)
    .values({ projectId, documentId, content: "old version", batchId, authorId: ids.owner })
    .returning({ id: snapshots.id });
  snapshotId = snapshot!.id;
});

beforeEach(async () => {
  await db.update(documents).set({ content: "current" }).where(eq(documents.id, documentId));
});

afterAll(async () => {
  await db.delete(users).where(eq(users.id, ids.owner));
  await db.delete(users).where(eq(users.id, ids.viewer));
  await db.delete(users).where(eq(users.id, ids.stranger));
  await pool.end();
});

describe("POST /api/projects/:id/snapshots/:snapshotId/restore", () => {
  it("restores a batch for the owner", async () => {
    signIn(ids.owner);
    const res = await POST(req(), ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      documents: [{ documentId, path: "main.tex" }],
    });
    expect(await content()).toBe("old version");
  });

  it("forbids a viewer member instead of pretending the snapshot is missing", async () => {
    signIn(ids.viewer);
    const res = await POST(req(), ctx());
    expect(res.status).toBe(403);
    expect(await content()).toBe("current");
  });

  it("404s a stranger who has no access to the project", async () => {
    signIn(ids.stranger);
    expect((await POST(req(), ctx())).status).toBe(404);
  });

  it("404s an invalid snapshot id", async () => {
    signIn(ids.owner);
    const res = await POST(req(), {
      params: Promise.resolve({ projectId, snapshotId: crypto.randomUUID() }),
    } as never);
    expect(res.status).toBe(404);
  });
});
