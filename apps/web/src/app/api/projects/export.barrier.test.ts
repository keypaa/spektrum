// @vitest-environment node
// End-to-end barrier check through both HTTP export handlers: a remote Yjs
// update whose compaction batch has not flushed must still reach the zip.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@spektrum/db";
import { documents, projects, users } from "@spektrum/db/schema";
import * as Y from "yjs";
import { readZip } from "@/lib/import/zip";
import { ROOM_TEXT_KEY } from "@/lib/collab-room";
import { appendUpdate, loadRoom } from "@/lib/yjs-store";

const OWNER = `export-barrier-${crypto.randomUUID()}`;

vi.mock("@/auth/session", async (io) => {
  const actual = await io<typeof import("@/auth/session")>();
  return {
    ...actual,
    requireUser: async () => ({ id: OWNER, email: `${OWNER}@test.local`, role: "owner" }),
  };
});
vi.mock("@spektrum/shared/rate-limit", async (io) => {
  const actual = await io<typeof import("@spektrum/shared/rate-limit")>();
  return {
    ...actual,
    consume: async () => ({ allowed: true, retryAfterMs: 0 }),
  };
});

import { GET as getOne } from "./[projectId]/export/route";
import { GET as getAll } from "./export/route";

let projectId: string;
let fileName: string;

beforeAll(async () => {
  await db.insert(users).values({ id: OWNER, email: `${OWNER}@test.local`, name: "EB" });
  const [p] = await db
    .insert(projects)
    .values({ ownerId: OWNER, name: `Barrier ${OWNER}` })
    .returning({ id: projects.id });
  projectId = p!.id;
  fileName = `barrier-${crypto.randomUUID().slice(0, 8)}.tex`;
  const [doc] = await db
    .insert(documents)
    .values({ projectId, path: fileName, kind: "tex", content: "stale export" })
    .returning({ id: documents.id });
  await loadRoom(projectId, doc!.id);
  const remote = new Y.Doc();
  remote.getText(ROOM_TEXT_KEY).insert(0, `merged export ${OWNER}`);
  await appendUpdate(projectId, doc!.id, Y.encodeStateAsUpdate(remote));
});

afterAll(async () => {
  await db.delete(users).where(eq(users.id, OWNER));
  await pool.end();
});

function zippedText(bytes: Uint8Array): string {
  return readZip(bytes)
    .map((entry) => new TextDecoder().decode(entry.data))
    .join("\n");
}

describe("export barrier", () => {
  it("GET /api/projects/:id/export contains the merged remote text", async () => {
    const res = await getOne(new Request("http://x") as never, {
      params: Promise.resolve({ projectId }),
    });
    expect(res.status).toBe(200);
    expect(zippedText(new Uint8Array(await res.arrayBuffer()))).toContain(
      `merged export ${OWNER}`,
    );
  });

  it("GET /api/projects/export contains the merged remote text", async () => {
    const res = await getAll();
    expect(res.status).toBe(200);
    expect(zippedText(new Uint8Array(await res.arrayBuffer()))).toContain(
      `merged export ${OWNER}`,
    );
  });
});
