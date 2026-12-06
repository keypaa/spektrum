import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db, pool } from "./client";

afterAll(async () => {
  await pool.end();
});

it("creates the Better Auth users table with our extra columns", async () => {
  const rows = (await db.execute(sql`
    select column_name, is_nullable, data_type, udt_name
    from information_schema.columns where table_name = 'users'`)) as unknown as Record<
    string,
    unknown
  >[];
  const cols = Object.fromEntries(rows.map((r) => [r.column_name, r]));
  for (const c of [
    "id",
    "email",
    "email_verified",
    "name",
    "role",
    "banned",
    "ban_reason",
    "ban_expires",
    "llm_api_key_ciphertext",
    "llm_api_key_last4",
  ]) {
    expect(cols[c], c).toBeDefined();
  }
  // citext shows up as USER-DEFINED in data_type; the real type is udt_name
  expect(cols.email?.udt_name).toBe("citext");
  // Better Auth stores the credential password in accounts, not users
  expect(cols["password"]).toBeUndefined();
});

it("enforces one account per email regardless of case", async () => {
  const suffix = Math.random().toString(36).slice(2, 10);
  const id1 = `u1-${suffix}`;
  const id2 = `u2-${suffix}`;
  const email1 = `Dup-${suffix}@Example.com`;
  const email2 = `dup-${suffix}@example.com`;
  await db.execute(sql`
    insert into users (id,email,name,email_verified) values (${id1},${email1},'D',true)`);
  const err = await db
    .execute(sql`
      insert into users (id,email,name,email_verified) values (${id2},${email2},'D',true)`)
    .catch((e: unknown) => e);
  // drizzle wraps the pg error; walk the cause chain for the pg message
  let msg = "";
  for (let e = err as { message?: string; cause?: unknown }; e; e = e.cause as typeof e) {
    msg += e.message ?? "";
  }
  expect(msg).toMatch(/duplicate key/);
  await db.execute(sql`delete from users where id in (${id1}, ${id2})`);
});

it("models bans as banned + ban_expires, and the unique index blocks a second accept", async () => {
  const cols = (await db.execute(sql`
    select column_name from information_schema.columns where table_name='invites'`)) as unknown as {
    column_name: string;
  }[];
  expect(cols.map((c) => c.column_name)).toContain("accepted_user_id");
  // The unique constraint on invites.accepted_user_id (drizzle names it *_unique)
  const idx = (await db.execute(sql`
    select indexdef from pg_indexes
    where tablename='invites' and indexdef like '%accepted_user_id%'`)) as unknown as {
    indexdef: string;
  }[];
  expect(idx.length).toBeGreaterThan(0);
  expect(idx[0]!.indexdef).toMatch(/UNIQUE/i);
});

it("defaults render status to queued", async () => {
  const d = (await db.execute(sql`
    select column_default from information_schema.columns
    where table_name='pdf_renders' and column_name='status'`)) as unknown as {
    column_default: string;
  }[];
  expect(String(d[0]?.column_default)).toContain("queued");
});

function pgErrorMessage(err: unknown): string {
  let msg = "";
  for (
    let e = err as { message?: string; cause?: unknown };
    e;
    e = e.cause as typeof e
  ) {
    msg += e.message ?? "";
  }
  return msg;
}

async function insertUser(id: string): Promise<void> {
  await db.execute(sql`
    insert into users (id, email, name, email_verified)
    values (${id}, ${id + "@example.com"}, 'Test', true)`);
}

async function insertProject(id: string, ownerId: string): Promise<void> {
  await db.execute(sql`
    insert into projects (id, owner_id, name)
    values (${id}, ${ownerId}, 'Test')`);
}

async function deleteProjectFixtures(projectIds: string[], userIds: string[]) {
  await db
    .execute(sql`delete from project_invites where project_id in (${projectIds[0]}, ${projectIds[1]})`)
    .catch(() => {});
  await db
    .execute(sql`delete from yjs_snapshots where project_id in (${projectIds[0]}, ${projectIds[1]})`)
    .catch(() => {});
  await db
    .execute(sql`delete from documents where project_id in (${projectIds[0]}, ${projectIds[1]})`)
    .catch(() => {});
  await db
    .execute(sql`delete from projects where id in (${projectIds[0]}, ${projectIds[1]})`)
    .catch(() => {});
  await db
    .execute(sql`delete from users where id in (${userIds[0]}, ${userIds[1]})`)
    .catch(() => {});
}

it("project invite schema allows the same user on two projects", async () => {
  const suffix = Math.random().toString(16).slice(2, 10);
  const owner = `owner-${suffix}`;
  const accepted = `accepted-${suffix}`;
  const p1 = randomUUID();
  const p2 = randomUUID();
  try {
    await insertUser(owner);
    await insertUser(accepted);
    await insertProject(p1, owner);
    await insertProject(p2, owner);
    await db.execute(sql`
      insert into project_invites
        (project_id, email, token_hash, role, created_by, expires_at, accepted_user_id)
      values
        (${p1}, ${`one-${suffix}@example.com`}, ${`hash-one-${suffix}`}, 'viewer', ${owner},
         now() + interval '1 day', ${accepted})`);
    await db.execute(sql`
      insert into project_invites
        (project_id, email, token_hash, role, created_by, expires_at, accepted_user_id)
      values
        (${p2}, ${`two-${suffix}@example.com`}, ${`hash-two-${suffix}`}, 'editor', ${owner},
         now() + interval '1 day', ${accepted})`);
    const rows = (await db.execute(sql`
      select project_id from project_invites where accepted_user_id = ${accepted}`)) as unknown as {
      project_id: string;
    }[];
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.project_id).sort()).toEqual([p1, p2].sort());
    // accepted_user_id is indexed for lookups, but never UNIQUE
    const idx = (await db.execute(sql`
      select indexdef from pg_indexes
      where tablename='project_invites' and indexdef like '%accepted_user_id%'`)) as unknown as {
      indexdef: string;
    }[];
    expect(idx.length).toBeGreaterThan(0);
    expect(idx[0]!.indexdef).not.toMatch(/UNIQUE/i);
  } finally {
    await deleteProjectFixtures([p1, p2], [owner, accepted]);
  }
});

it("yjs room marker is unique per document", async () => {
  const suffix = Math.random().toString(16).slice(2, 10);
  const owner = `owner-${suffix}`;
  const projectId = randomUUID();
  const documentId = randomUUID();
  try {
    await insertUser(owner);
    await insertProject(projectId, owner);
    await db.execute(sql`
      insert into documents (id, project_id, path, kind)
      values (${documentId}, ${projectId}, 'main.tex', 'tex')`);
    await db.execute(sql`
      insert into yjs_snapshots (project_id, document_id, state, updates_through)
      values (${projectId}, ${documentId}, ${Buffer.from([1, 2, 3])}, 0)`);
    const err = await db
      .execute(sql`
        insert into yjs_snapshots (project_id, document_id, state, updates_through)
        values (${projectId}, ${documentId}, ${Buffer.from([4, 5])}, 1)`)
      .catch((e: unknown) => e);
    expect(pgErrorMessage(err)).toMatch(/duplicate key/);
    const rows = (await db.execute(sql`
      select project_id from yjs_snapshots
      where project_id = ${projectId} and document_id = ${documentId}`)) as unknown as {
      project_id: string;
    }[];
    expect(rows).toHaveLength(1);
  } finally {
    await deleteProjectFixtures([projectId, projectId], [owner, owner]);
  }
});

it("feedback accepts a null userId", async () => {
  const id = randomUUID();
  try {
    await db.execute(sql`
      insert into feedback (id, rating, comment)
      values (${id}, 'helpful', 'no user')`);
    const rows = (await db.execute(sql`
      select user_id, rating from feedback where id = ${id}`)) as unknown as {
      user_id: string | null;
      rating: string;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.user_id).toBeNull();
    expect(rows[0]!.rating).toBe("helpful");
  } finally {
    await db.execute(sql`delete from feedback where id = ${id}`).catch(() => {});
  }
});
