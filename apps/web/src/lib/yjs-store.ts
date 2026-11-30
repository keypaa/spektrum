// Yjs room persistence — design §4 (collaboration/sharing).
//
// `documents.content` remains the compile/export source of truth. This module
// owns the durable CRDT log: `yjs_updates` is append-only and every update is
// written there *before* it is published; `yjs_snapshots` holds both a
// compacted state and the marker that makes an inline document a Yjs room.
// Compaction batches snapshots only — it never delays an update's insert.

import { and, asc, eq, gt, inArray, lte } from "drizzle-orm";
import * as Y from "yjs";
import { db } from "@spektrum/db";
import { documents, yjsSnapshots, yjsUpdates } from "@spektrum/db/schema";
import { revisionHash } from "@spektrum/shared/revision";
import { ROOM_TEXT_KEY } from "./collab-room";
import { projectDocumentContent } from "./documents";

/** The single Y.Text every room binds. Task 9's client uses the same constant. */
export { ROOM_TEXT_KEY };

const TEXT_KINDS: readonly string[] = ["tex", "bib", "csv", "other"];

/** One bus channel per room; payloads are opaque base64-wrapped envelopes. */
export function roomChannel(projectId: string, documentId: string): string {
  return `spektrum:room:${projectId}:${documentId}`;
}

export interface RoomBroadcast {
  /** Unique per open socket: the sender drops its own bus echoes. */
  instance: string;
  kind: "update" | "awareness";
  /** base64 of the binary Yjs/awareness update. */
  payload: string;
}

/**
 * The bus passes strings verbatim and SSE frames split on newlines, so the
 * envelope is base64(JSON(...)): no raw newlines, no bus-side codec.
 */
export function encodeRoomBroadcast(message: RoomBroadcast): string {
  return Buffer.from(JSON.stringify(message)).toString("base64");
}

export function decodeRoomBroadcast(raw: string): RoomBroadcast | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const value = parsed as Record<string, unknown>;
    if (typeof value.instance !== "string" || typeof value.payload !== "string") return null;
    if (value.kind !== "update" && value.kind !== "awareness") return null;
    return { instance: value.instance, kind: value.kind, payload: value.payload };
  } catch {
    return null;
  }
}

/**
 * Build the room's Y.Doc from its snapshot and every update after the
 * snapshot's watermark. Absent marker: seed from `documents.content ?? ""` and
 * insert the marker with ON CONFLICT DO NOTHING; on a lost race, reload the
 * winner's state instead of seeding a second time.
 */
export async function loadRoom(projectId: string, documentId: string): Promise<Y.Doc> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const [marker] = await db
      .select({ state: yjsSnapshots.state, updatesThrough: yjsSnapshots.updatesThrough })
      .from(yjsSnapshots)
      .where(and(eq(yjsSnapshots.projectId, projectId), eq(yjsSnapshots.documentId, documentId)))
      .limit(1);

    if (marker) {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, new Uint8Array(marker.state));
      const updates = await db
        .select({ id: yjsUpdates.id, update: yjsUpdates.update })
        .from(yjsUpdates)
        .where(
          and(
            eq(yjsUpdates.projectId, projectId),
            eq(yjsUpdates.documentId, documentId),
            gt(yjsUpdates.id, marker.updatesThrough),
          ),
        )
        .orderBy(asc(yjsUpdates.id));
      for (const row of updates) Y.applyUpdate(doc, new Uint8Array(row.update));
      return doc;
    }

    const [row] = await db
      .select({ content: documents.content })
      .from(documents)
      .where(and(eq(documents.projectId, projectId), eq(documents.id, documentId)))
      .limit(1);
    if (!row) throw new Error("Yjs room document not found");

    const doc = new Y.Doc();
    const text = doc.getText(ROOM_TEXT_KEY);
    const seed = row.content ?? "";
    if (seed !== "") text.insert(0, seed);

    const inserted = await db
      .insert(yjsSnapshots)
      .values({ projectId, documentId, state: Y.encodeStateAsUpdate(doc), updatesThrough: 0 })
      .onConflictDoNothing()
      .returning({ projectId: yjsSnapshots.projectId });
    if (inserted.length > 0) return doc;
    // Another connection seeded first; discard this local seed and reload.
  }
  throw new Error("Yjs room snapshot could not be resolved");
}

/** Current merged text, useful to the projection barrier in Task 10. */
export async function roomText(projectId: string, documentId: string): Promise<string> {
  const doc = await loadRoom(projectId, documentId);
  return doc.getText(ROOM_TEXT_KEY).toString();
}

/**
 * Durable write first, publish second. `publish` is optional so callers that
 * only persist (replay/flush paths) keep the three-argument interface.
 */
export async function appendUpdate(
  projectId: string,
  documentId: string,
  update: Uint8Array,
  publish?: () => Promise<void>,
): Promise<void> {
  await db.insert(yjsUpdates).values({
    projectId,
    documentId,
    update: new Uint8Array(update),
  });
  if (publish) await publish();
}

/**
 * Compact every pending update into the snapshot in one transaction. Only
 * rows with `id <= updatesThrough` are deleted, and the conditional update
 * makes a losing concurrent compaction a no-op instead of a lost write.
 */
export async function flushRoom(projectId: string, documentId: string): Promise<void> {
  const [marker] = await db
    .select({ state: yjsSnapshots.state, updatesThrough: yjsSnapshots.updatesThrough })
    .from(yjsSnapshots)
    .where(and(eq(yjsSnapshots.projectId, projectId), eq(yjsSnapshots.documentId, documentId)))
    .limit(1);
  if (!marker) return;

  const updates = await db
    .select({ id: yjsUpdates.id, update: yjsUpdates.update })
    .from(yjsUpdates)
    .where(
      and(
        eq(yjsUpdates.projectId, projectId),
        eq(yjsUpdates.documentId, documentId),
        gt(yjsUpdates.id, marker.updatesThrough),
      ),
    )
    .orderBy(asc(yjsUpdates.id));
  if (updates.length === 0) return;

  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(marker.state));
  for (const row of updates) Y.applyUpdate(doc, new Uint8Array(row.update));
  const state = Y.encodeStateAsUpdate(doc);
  const through = updates[updates.length - 1]!.id;

  await db.transaction(async (tx) => {
    const written = await tx
      .update(yjsSnapshots)
      .set({ state, updatesThrough: through })
      .where(
        and(
          eq(yjsSnapshots.projectId, projectId),
          eq(yjsSnapshots.documentId, documentId),
          eq(yjsSnapshots.updatesThrough, marker.updatesThrough),
        ),
      )
      .returning({ projectId: yjsSnapshots.projectId });
    if (written.length === 0) return;
    await tx
      .delete(yjsUpdates)
      .where(
        and(
          eq(yjsUpdates.projectId, projectId),
          eq(yjsUpdates.documentId, documentId),
          lte(yjsUpdates.id, through),
        ),
      );
  });
}

/**
 * Project-wide barrier used by compile/export. Every inline text room is
 * compacted and — when it has a snapshot marker — its merged Y.Text is
 * projected into `documents.content`, the column those consumers read. The
 * projection deliberately comes *after* compaction so an update still sitting
 * in `yjs_updates` (a socket whose batch has not flushed) is included.
 *
 * Only rooms that already exist are projected: creating a marker for every
 * legacy document here would make a solo editor's next save look Yjs-backed.
 * The revision hash is recomputed last, so callers can compare against the
 * post-projection state.
 */
export async function flushProject(projectId: string): Promise<string> {
  const docs = await db
    .select({
      id: documents.id,
      kind: documents.kind,
      blobKey: documents.blobKey,
    })
    .from(documents)
    .where(eq(documents.projectId, projectId));
  const eligible = docs.filter(
    (doc) => doc.blobKey == null && TEXT_KINDS.includes(doc.kind),
  );
  if (eligible.length > 0) {
    // One batched marker lookup instead of a SELECT per document.
    const markers = await db
      .select({ documentId: yjsSnapshots.documentId })
      .from(yjsSnapshots)
      .where(
        and(
          eq(yjsSnapshots.projectId, projectId),
          inArray(
            yjsSnapshots.documentId,
            eligible.map((doc) => doc.id),
          ),
        ),
      );
    const marked = new Set(markers.map((row) => row.documentId));
    for (const doc of eligible) {
      if (!marked.has(doc.id)) continue;
      await flushRoom(projectId, doc.id);
      const text = await roomText(projectId, doc.id);
      // Compare against the current row, not the pre-loop snapshot: another
      // barrier may have projected this document already.
      const [current] = await db
        .select({ content: documents.content })
        .from(documents)
        .where(and(eq(documents.id, doc.id), eq(documents.projectId, projectId)))
        .limit(1);
      if (current && current.content !== text) {
        await projectDocumentContent(projectId, doc.id, text);
      }
    }
  }
  const final = await db
    .select({ path: documents.path, content: documents.content, blobKey: documents.blobKey })
    .from(documents)
    .where(eq(documents.projectId, projectId));
  return revisionHash(
    final.map((row) => ({ path: row.path, content: row.content, blobKey: row.blobKey })),
  );
}
