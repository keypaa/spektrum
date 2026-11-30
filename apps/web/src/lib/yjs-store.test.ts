import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { db, pool } from "@spektrum/db";
import { documents, projects, users, yjsSnapshots, yjsUpdates } from "@spektrum/db/schema";
import { revisionHash } from "@spektrum/shared/revision";

// Module under test — Task 8 does not exist yet, so this file is RED on first run.
import {
  appendUpdate,
  flushProject,
  flushRoom,
  loadRoom,
  roomText,
  ROOM_TEXT_KEY,
} from "./yjs-store";

const OWNER = `yjs-store-owner-${randomUUID()}`;
let projectId: string;

function contentUpdate(text: string, doc = new Y.Doc()): Uint8Array {
  const ytext = doc.getText(ROOM_TEXT_KEY);
  ytext.insert(ytext.length, text);
  return Y.encodeStateAsUpdate(doc);
}

async function insertDocument(content: string | null, blobKey: string | null = null, path = randomUUID() + ".tex") {
  const [row] = await db
    .insert(documents)
    .values({ projectId, path, kind: "tex", content, blobKey })
    .returning({ id: documents.id, path: documents.path });
  return row!;
}

async function snapshotRow(documentId: string) {
  const [row] = await db
    .select()
    .from(yjsSnapshots)
    .where(and(eq(yjsSnapshots.projectId, projectId), eq(yjsSnapshots.documentId, documentId)))
    .limit(1);
  return row;
}

async function updateRows(documentId: string) {
  return db
    .select()
    .from(yjsUpdates)
    .where(and(eq(yjsUpdates.projectId, projectId), eq(yjsUpdates.documentId, documentId)))
    .orderBy(yjsUpdates.id);
}

beforeAll(async () => {
  await db.insert(users).values({ id: OWNER, email: `${OWNER}@test.local`, name: "Owner" });
  const [row] = await db
    .insert(projects)
    .values({ ownerId: OWNER, name: "Yjs store", generalAccess: "invited" })
    .returning({ id: projects.id });
  projectId = row!.id;
});

afterAll(async () => {
  await db.delete(users).where(eq(users.id, OWNER));
  await pool.end();
});

describe("Yjs room persistence", () => {
  it("first connection seeds Y.Text from content ?? '' and inserts the snapshot marker", async () => {
    const doc = await insertDocument("seeded \\documentclass");
    const loaded = await loadRoom(projectId, doc.id);
    expect(loaded.getText(ROOM_TEXT_KEY).toString()).toBe("seeded \\documentclass");

    const empty = await insertDocument(null);
    expect((await loadRoom(projectId, empty.id)).getText(ROOM_TEXT_KEY).toString()).toBe("");

    const marker = await snapshotRow(doc.id);
    expect(marker).toBeDefined();
    expect(marker!.state.length).toBeGreaterThan(0);
    expect(marker!.updatesThrough).toBe(0);
  });

  it("second connection does not reseed from a changed documents.content", async () => {
    const doc = await insertDocument("original");
    const first = await loadRoom(projectId, doc.id);
    const before = await snapshotRow(doc.id);

    await db.update(documents).set({ content: "clobbering content" }).where(eq(documents.id, doc.id));
    const second = await loadRoom(projectId, doc.id);
    const after = await snapshotRow(doc.id);

    expect(second.getText(ROOM_TEXT_KEY).toString()).toBe("original");
    expect(Buffer.from(after!.state)).toEqual(Buffer.from(before!.state));
    expect(first.getText(ROOM_TEXT_KEY).toString()).toBe("original");
  });

  it("appendUpdate persists before publish and loadRoom replays the update", async () => {
    const doc = await insertDocument("");
    await loadRoom(projectId, doc.id);
    const update = contentUpdate("hello peers");

    let published = false;
    await appendUpdate(projectId, doc.id, update, async () => {
      const rows = await updateRows(doc.id);
      expect(rows).toHaveLength(1);
      expect(Buffer.from(rows[0]!.update)).toEqual(Buffer.from(update));
      published = true;
    });
    expect(published).toBe(true);

    const reloaded = await loadRoom(projectId, doc.id);
    expect(reloaded.getText(ROOM_TEXT_KEY).toString()).toBe("hello peers");
    expect(await roomText(projectId, doc.id)).toBe("hello peers");
  });

  it("flushRoom compacts into the snapshot and deletes only rows through the watermark", async () => {
    const doc = await insertDocument("");
    await loadRoom(projectId, doc.id);
    const remote = new Y.Doc();
    await appendUpdate(projectId, doc.id, contentUpdate("one ", remote));
    await appendUpdate(projectId, doc.id, contentUpdate("two", remote));
    const pending = await updateRows(doc.id);
    expect(pending).toHaveLength(2);
    const watermark = pending[1]!.id;

    await flushRoom(projectId, doc.id);

    const marker = await snapshotRow(doc.id);
    const remaining = await updateRows(doc.id);
    expect(remaining).toHaveLength(0);
    expect(marker!.updatesThrough).toBe(watermark);
    expect(await roomText(projectId, doc.id)).toBe("one two");

    await appendUpdate(projectId, doc.id, contentUpdate(" three", remote));
    const later = await updateRows(doc.id);
    expect(later).toHaveLength(1);
    expect(later[0]!.id).toBeGreaterThan(watermark);
    await flushRoom(projectId, doc.id);
    expect((await snapshotRow(doc.id))!.updatesThrough).toBe(later[0]!.id);
  });

  it("flushProject compacts every eligible document and returns the DB revisionHash", async () => {
    const a = await insertDocument("alpha", null, "a.tex");
    const b = await insertDocument("beta", null, "b.bib");
    const blob = await insertDocument(null, "sha256-blob", "blob.tex");
    const image = await insertDocument(null, null, "pic.png");
    await db.update(documents).set({ kind: "img" }).where(eq(documents.id, image.id));
    await loadRoom(projectId, a.id);
    await loadRoom(projectId, b.id);
    await appendUpdate(projectId, a.id, contentUpdate("+A"));
    await appendUpdate(projectId, b.id, contentUpdate("+B"));

    const hash = await flushProject(projectId);

    expect(await updateRows(a.id)).toHaveLength(0);
    expect(await updateRows(b.id)).toHaveLength(0);
    expect((await snapshotRow(a.id))!.updatesThrough).toBeGreaterThan(0);
    expect((await snapshotRow(b.id))!.updatesThrough).toBeGreaterThan(0);
    expect(await snapshotRow(blob.id)).toBeUndefined();
    expect(await snapshotRow(image.id)).toBeUndefined();

    const rows = await db
      .select({ path: documents.path, content: documents.content, blobKey: documents.blobKey })
      .from(documents)
      .where(eq(documents.projectId, projectId));
    expect(hash).toBe(
      revisionHash(rows.map((r) => ({ path: r.path, content: r.content, blobKey: r.blobKey }))),
    );
  });

  it("flushProject does not bump projects.updated_at when nothing changed", async () => {
    const doc = await insertDocument("same", null, "same.tex");
    await loadRoom(projectId, doc.id);
    await appendUpdate(projectId, doc.id, contentUpdate("+A"));
    await flushProject(projectId);
    const [before] = await db
      .select({ updatedAt: projects.updatedAt })
      .from(projects)
      .where(eq(projects.id, projectId));
    expect(before!.updatedAt).toBeInstanceOf(Date);

    await flushProject(projectId);

    const [after] = await db
      .select({ updatedAt: projects.updatedAt })
      .from(projects)
      .where(eq(projects.id, projectId));
    expect(after!.updatedAt.getTime()).toBe(before!.updatedAt.getTime());
  });

  it("flushProject projects an uncompacted socket update into documents.content", async () => {
    const doc = await insertDocument("base", null, "barrier.tex");
    const room = await loadRoom(projectId, doc.id);
    // The socket has persisted the update but its compaction batch has not
    // run: only yjs_updates holds the new text when the barrier starts. Seed
    // the remote doc from the room so the append position is deterministic.
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(room));
    const remoteText = remote.getText(ROOM_TEXT_KEY);
    remoteText.insert(remoteText.length, " + remote");
    await appendUpdate(projectId, doc.id, Y.encodeStateAsUpdate(remote));
    expect((await updateRows(doc.id)).length).toBe(1);

    await flushProject(projectId);

    const [row] = await db
      .select({ content: documents.content })
      .from(documents)
      .where(eq(documents.id, doc.id));
    expect(row!.content).toBe("base + remote");
    expect((await updateRows(doc.id)).length).toBe(0);
  });
});
