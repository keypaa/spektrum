import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@spektrum/db";
import { projects, users } from "@spektrum/db/schema";
import { createComment, listComments } from "./comments";

const run = Math.random().toString(36).slice(2, 10);
const userId = `comments-${run}`;
const projectId = crypto.randomUUID();

beforeAll(async () => {
  await db.insert(users).values({
    id: userId,
    email: `comments-${run}@test.local`,
    name: "C",
  });
  await db.insert(projects).values({ id: projectId, ownerId: userId, name: "Comments" });
});

afterAll(async () => {
  await db.delete(projects).where(eq(projects.id, projectId));
  await db.delete(users).where(eq(users.id, userId));
  await pool.end();
});

describe("comment store", () => {
  it("lists no comments for a fresh project", async () => {
    expect(await listComments({ projectId })).toEqual([]);
  });

  it("creates a comment with its selected line range and quote", async () => {
    const created = await createComment({
      projectId,
      userId,
      path: "main.tex",
      startLine: 12,
      endLine: 15,
      quote: "\\section{Introduction}",
      body: "Tighten this paragraph.",
    });

    expect(created).toMatchObject({
      projectId,
      userId,
      path: "main.tex",
      startLine: 12,
      endLine: 15,
      quote: "\\section{Introduction}",
      body: "Tighten this paragraph.",
      resolvedAt: null,
    });

    const listed = await listComments({ projectId });
    expect(listed.map((row) => row.id)).toContain(created.id);
    expect(listed[0]).toMatchObject({ id: created.id, body: "Tighten this paragraph." });
  });
});
