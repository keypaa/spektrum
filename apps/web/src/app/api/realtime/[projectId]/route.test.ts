import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDecoder, readVarUint, readVarUint8Array } from "lib0/decoding";
import { createEncoder, toUint8Array, writeVarUint, writeVarUint8Array } from "lib0/encoding";
import {
  messageYjsSyncStep1,
  messageYjsSyncStep2,
  messageYjsUpdate,
  writeSyncStep1,
  writeSyncStep2,
} from "y-protocols/sync";
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { db, pool } from "@spektrum/db";
import { documents, projectMembers, projects, users, yjsSnapshots, yjsUpdates } from "@spektrum/db/schema";

const getSessionMock = vi.hoisted(() =>
  vi.fn(async (_args: { headers: Headers }) => null as { user: { id: string; role: string } } | null),
);
const upgradeMock = vi.hoisted(() => vi.fn());
const publishMock = vi.hoisted(() => vi.fn(async (_channel: string, _payload: string) => {}));
const subscribeMock = vi.hoisted(() => vi.fn(() => () => {}));

vi.mock("../../../../auth/auth", () => ({ auth: { api: { getSession: getSessionMock } } }));
vi.mock("@vercel/functions", () => ({ upgradeWebSocket: upgradeMock }));
vi.mock("@spektrum/shared/realtime-bus", () => ({
  realtimeBus: { publish: publishMock, subscribe: subscribeMock },
}));

import {
  LINK_ACCESS_COOKIE,
  signLinkAccess,
} from "../../../../lib/access";
import { ROOM_TEXT_KEY, roomText } from "../../../../lib/yjs-store";
import { GET, serveRoomSocket } from "./route";

const OWNER = `rt-owner-${randomUUID()}`;
const VIEWER = `rt-viewer-${randomUUID()}`;
const TOKEN = "room-token-before-rotation";
const HASH = createHash("sha256").update(TOKEN).digest("hex");
const NEW_HASH = createHash("sha256").update("rotated-room-token").digest("hex");
let projectId: string;
let linkProjectId: string;
let documentId: string;
let linkDocumentId: string;

type Handler = (ws: unknown) => void | Promise<void>;
let captured: Handler | undefined;
const sockets: FakeSocket[] = [];

class FakeSocket extends EventEmitter {
  readonly sent: Uint8Array[] = [];
  closed: { code: number; reason: string } | null = null;

  send(data: Uint8Array | Buffer | string): void {
    this.sent.push(typeof data === "string" ? Buffer.from(data) : new Uint8Array(data));
  }

  close(code = 1000, reason = ""): void {
    if (this.closed) return;
    this.closed = { code, reason };
    this.emit("close", code, reason);
  }
}

function frameSync(sync: Uint8Array): Uint8Array {
  const e = createEncoder();
  writeVarUint(e, 0);
  writeVarUint8Array(e, sync);
  return toUint8Array(e);
}

function frameAwareness(update: Uint8Array): Uint8Array {
  const e = createEncoder();
  writeVarUint(e, 1);
  writeVarUint8Array(e, update);
  return toUint8Array(e);
}

function syncStep1(doc: Y.Doc): Uint8Array {
  const e = createEncoder();
  writeSyncStep1(e, doc);
  return toUint8Array(e);
}

function syncStep2(doc: Y.Doc, stateVector?: Uint8Array): Uint8Array {
  const e = createEncoder();
  writeSyncStep2(e, doc, stateVector);
  return toUint8Array(e);
}

function updateFrame(update: Uint8Array): Uint8Array {
  const e = createEncoder();
  writeVarUint(e, 0);
  writeVarUint8Array(e, (() => {
    const inner = createEncoder();
    writeVarUint(inner, messageYjsUpdate);
    writeVarUint8Array(inner, update);
    return toUint8Array(inner);
  })());
  return toUint8Array(e);
}

function innerSyncType(frame: Uint8Array): number {
  const d = createDecoder(frame);
  readVarUint(d);
  return readVarUint(createDecoder(readVarUint8Array(d)));
}

function isSyncMessage(frame: Uint8Array, innerType: number): boolean {
  const d = createDecoder(frame);
  if (readVarUint(d) !== 0) return false;
  return readVarUint(createDecoder(readVarUint8Array(d))) === innerType;
}

function syncPayload(frame: Uint8Array, innerType: number): Uint8Array {
  const d = createDecoder(frame);
  readVarUint(d);
  const sync = createDecoder(readVarUint8Array(d));
  expect(readVarUint(sync)).toBe(innerType);
  return readVarUint8Array(sync);
}

function textUpdate(text: string, doc = new Y.Doc()): Uint8Array {
  const ytext = doc.getText(ROOM_TEXT_KEY);
  ytext.insert(ytext.length, text);
  return Y.encodeStateAsUpdate(doc);
}

async function updateRows(documentId: string) {
  return db
    .select()
    .from(yjsUpdates)
    .where(and(eq(yjsUpdates.projectId, projectId), eq(yjsUpdates.documentId, documentId)))
    .orderBy(yjsUpdates.id);
}

async function openSocket(targetProject: string, docId: string, cookie?: string): Promise<FakeSocket> {
  const headers = new Headers(cookie ? { cookie } : {});
  const request = new Request(
    `http://localhost/api/realtime/${targetProject}?room=${targetProject}:${docId}`,
    { headers },
  );
  const response = await GET(request, {
    params: Promise.resolve({ projectId: targetProject }),
  } as Parameters<typeof GET>[1]);
  expect(response.status).toBe(204);
  const handler = captured;
  captured = undefined;
  expect(handler).toBeTypeOf("function");
  const ws = new FakeSocket();
  await handler!(ws);
  sockets.push(ws);
  return ws;
}

function send(ws: FakeSocket, frame: Uint8Array): void {
  ws.emit("message", Buffer.from(frame), false);
}

beforeAll(async () => {
  await db.insert(users).values([
    { id: OWNER, email: `${OWNER}@test.local`, name: "Owner" },
    { id: VIEWER, email: `${VIEWER}@test.local`, name: "Viewer" },
  ]);
  const [row] = await db
    .insert(projects)
    .values({ ownerId: OWNER, name: "Realtime", generalAccess: "invited" })
    .returning({ id: projects.id });
  projectId = row!.id;
  await db.insert(projectMembers).values({ projectId, userId: VIEWER, role: "viewer" });
  const [link] = await db
    .insert(projects)
    .values({ ownerId: OWNER, name: "Link room", generalAccess: "link", shareTokenHash: HASH })
    .returning({ id: projects.id });
  linkProjectId = link!.id;
  const [linkDoc] = await db
    .insert(documents)
    .values({ projectId: linkProjectId, path: "link.tex", kind: "tex", content: "" })
    .returning({ id: documents.id });
  linkDocumentId = linkDoc!.id;
});

beforeEach(async () => {
  const [doc] = await db
    .insert(documents)
    .values({ projectId, path: `main-${randomUUID()}.tex`, kind: "tex", content: "server text" })
    .returning({ id: documents.id });
  documentId = doc!.id;

  upgradeMock.mockReset();
  upgradeMock.mockImplementation(async (handler: Handler) => {
    captured = handler;
    return new Response(null, { status: 204 });
  });
  publishMock.mockReset();
  subscribeMock.mockReset();
  subscribeMock.mockImplementation(() => () => {});
  getSessionMock.mockReset();
  getSessionMock.mockResolvedValue({ user: { id: OWNER, role: "owner" } });
});

afterEach(async () => {
  for (const ws of sockets) ws.close();
  sockets.length = 0;
  await db.update(projects).set({ shareTokenHash: HASH }).where(eq(projects.id, linkProjectId));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
});

afterAll(async () => {
  for (const ws of sockets) ws.removeAllListeners();
  await db.delete(users).where(eq(users.id, OWNER));
  await pool.end();
});

describe("GET /api/realtime/[projectId]", () => {
  it("rejects a malformed or mismatched room before upgrading", async () => {
    const ctx = { params: Promise.resolve({ projectId }) } as Parameters<typeof GET>[1];
    const missing = await GET(new Request(`http://localhost/api/realtime/${projectId}`), ctx);
    expect(missing.status).toBe(400);
    const mismatch = await GET(
      new Request(`http://localhost/api/realtime/${projectId}?room=${randomUUID()}:${documentId}`),
      ctx,
    );
    expect(mismatch.status).toBe(400);
    expect(upgradeMock).not.toHaveBeenCalled();
  });

  it("sync step 1 and 2 exchange state with the room", async () => {
    const ws = await openSocket(projectId, documentId);
    expect(ws.sent.some((m) => innerSyncType(m) === messageYjsSyncStep1)).toBe(true);
    expect(ws.sent.some((m) => innerSyncType(m) === messageYjsSyncStep2)).toBe(true);

    const client = new Y.Doc();
    client.getText(ROOM_TEXT_KEY).insert(0, "client text");
    const before = ws.sent.length;
    send(ws, frameSync(syncStep1(client)));
    await vi.waitFor(() => expect(ws.sent.length).toBeGreaterThan(before));
    expect(innerSyncType(ws.sent.at(-1)!)).toBe(messageYjsSyncStep2);

    const serverState = Y.encodeStateVector(await import("../../../../lib/yjs-store").then((m) => m.loadRoom(projectId, documentId)));
    send(ws, frameSync(syncStep2(client, serverState)));
    // Step2 is applied locally but not re-persisted (the sender owns the row).
    const afterStep2 = ws.sent.length;
    send(ws, frameSync(syncStep1(new Y.Doc())));
    await vi.waitFor(() => expect(ws.sent.length).toBeGreaterThan(afterStep2));
    const applied = new Y.Doc();
    Y.applyUpdate(applied, syncPayload(ws.sent.at(-1)!, messageYjsSyncStep2));
    expect(applied.getText(ROOM_TEXT_KEY).toString()).toContain("client text");
    expect(await updateRows(documentId)).toHaveLength(0);
  });

  it("persists and publishes an update, with the row present before publish", async () => {
    const ws = await openSocket(projectId, documentId);
    const seen: Array<{ channel: string; payload: string; rows: number }> = [];
    publishMock.mockImplementation(async (channel: string, payload: string) => {
      const rows = await updateRows(documentId);
      seen.push({ channel, payload, rows: rows.length });
    });
    const remote = new Y.Doc();
    const update = textUpdate("publish me", remote);
    send(ws, updateFrame(update));

    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]!.rows).toBe(1);
    expect(seen[0]!.channel).toContain(`${projectId}:${documentId}`);
    const envelope = JSON.parse(Buffer.from(seen[0]!.payload, "base64").toString("utf8")) as {
      instance: string;
      kind: string;
      payload: string;
    };
    expect(envelope.instance).toBeTruthy();
    expect(envelope.kind).toBe("update");
    expect(Buffer.from(envelope.payload, "base64")).toEqual(Buffer.from(update));
    expect((await updateRows(documentId))[0]!.update).toEqual(update);
  });

  it("rejects a document update from a viewer without persisting it", async () => {
    getSessionMock.mockResolvedValue({ user: { id: VIEWER, role: "member" } });
    const ws = await openSocket(projectId, documentId);
    const before = await roomText(projectId, documentId);
    send(ws, updateFrame(textUpdate("viewer edit")));

    await vi.waitFor(() => expect(ws.closed).not.toBeNull());
    expect(ws.closed!.code).toBe(4403);
    const kinds = publishMock.mock.calls.map((c) => {
      const envelope = JSON.parse(Buffer.from(c[1] as string, "base64").toString("utf8")) as {
        kind: string;
      };
      return envelope.kind;
    });
    expect(kinds).not.toContain("update");
    expect(await updateRows(documentId)).toHaveLength(0);
    expect(await roomText(projectId, documentId)).toBe(before);
  });

  it("accepts an awareness message from a viewer", async () => {
    getSessionMock.mockResolvedValue({ user: { id: VIEWER, role: "member" } });
    const ws = await openSocket(projectId, documentId);
    const remote = new Y.Doc();
    const awareness = new Awareness(remote);
    awareness.setLocalStateField("user", { name: "Viewer", color: "#ffffff" });
    send(ws, frameAwareness(encodeAwarenessUpdate(awareness, [remote.clientID])));

    await vi.waitFor(() => expect(publishMock).toHaveBeenCalled());
    const payload = publishMock.mock.calls.find((c) => {
      const envelope = JSON.parse(Buffer.from(c[1] as string, "base64").toString("utf8")) as { kind: string };
      return envelope.kind === "awareness";
    })?.[1] as string | undefined;
    expect(payload).toBeDefined();
    expect(ws.closed).toBeNull();
  });

  it("accepts a sync step2 from a viewer without persisting it", async () => {
    getSessionMock.mockResolvedValue({ user: { id: VIEWER, role: "member" } });
    const ws = await openSocket(projectId, documentId);
    const client = new Y.Doc();
    client.getText(ROOM_TEXT_KEY).insert(0, "viewer sync payload");

    send(ws, frameSync(syncStep2(client)));
    // An empty state vector makes the server answer with its complete state,
    // proving the viewer's step2 was applied to the local doc.
    const before = ws.sent.length;
    send(ws, frameSync(syncStep1(new Y.Doc())));
    await vi.waitFor(() => expect(ws.sent.length).toBeGreaterThan(before));

    const replica = new Y.Doc();
    Y.applyUpdate(replica, syncPayload(ws.sent.at(-1)!, messageYjsSyncStep2));
    expect(replica.getText(ROOM_TEXT_KEY).toString()).toContain("viewer sync payload");
    expect(ws.closed).toBeNull();
    expect(await updateRows(documentId)).toHaveLength(0);
    expect(publishMock.mock.calls.some((c) => {
      const envelope = JSON.parse(Buffer.from(c[1] as string, "base64").toString("utf8")) as { kind: string };
      return envelope.kind === "update";
    })).toBe(false);
  });

  it("keeps the local doc and a peer in sync when publishing fails", async () => {
    publishMock.mockImplementation(async () => {
      throw new Error("Upstash unavailable");
    });
    const sender = await openSocket(projectId, documentId);
    const peer = await openSocket(projectId, documentId);
    const update = textUpdate("survives bus outage");

    send(sender, updateFrame(update));
    await vi.waitFor(() =>
      expect(peer.sent.some((frame) => isSyncMessage(frame, messageYjsUpdate))).toBe(true),
    );
    const relayed = peer.sent.filter((frame) => isSyncMessage(frame, messageYjsUpdate)).at(-1)!;
    const peerDoc = new Y.Doc();
    Y.applyUpdate(peerDoc, syncPayload(relayed, messageYjsUpdate));
    expect(peerDoc.getText(ROOM_TEXT_KEY).toString()).toContain("survives bus outage");

    const before = sender.sent.length;
    send(sender, frameSync(syncStep1(new Y.Doc())));
    await vi.waitFor(() => expect(sender.sent.length).toBeGreaterThan(before));
    const localDoc = new Y.Doc();
    Y.applyUpdate(localDoc, syncPayload(sender.sent.at(-1)!, messageYjsSyncStep2));
    expect(localDoc.getText(ROOM_TEXT_KEY).toString()).toContain("survives bus outage");

    expect(await updateRows(documentId)).toHaveLength(1);
    expect(sender.closed).toBeNull();
  });

  it("flushes the pending compaction batch on socket close", async () => {
    const ws = await openSocket(projectId, documentId);
    const [beforeMarker] = await db.select().from(yjsSnapshots).where(eq(yjsSnapshots.documentId, documentId));
    send(ws, updateFrame(textUpdate("before close")));
    await vi.waitFor(async () => expect(await updateRows(documentId)).toHaveLength(1));
    expect((await db.select().from(yjsSnapshots).where(eq(yjsSnapshots.documentId, documentId)))[0]!.updatesThrough).toBe(beforeMarker!.updatesThrough);

    ws.close();
    await vi.waitFor(async () => {
      const [marker] = await db.select().from(yjsSnapshots).where(eq(yjsSnapshots.documentId, documentId));
      expect(marker!.updatesThrough).toBeGreaterThan(beforeMarker!.updatesThrough);
    });
    expect(await updateRows(documentId)).toHaveLength(0);
    expect(await roomText(projectId, documentId)).toContain("before close");
  });

  it("closes at the function duration ceiling so the client can reconnect", async () => {
    const ws = new FakeSocket();
    await serveRoomSocket(ws, {
      projectId,
      documentId,
      cookieHeader: "",
      principal: { kind: "user", id: OWNER, role: "owner" },
      maxDurationMs: 20,
      heartbeatMs: 10_000,
      batchAgeMs: 10_000,
    });
    await vi.waitFor(() => expect(ws.closed).not.toBeNull());
    expect(ws.closed!.code).toBe(1000);
    expect(ws.closed!.reason).toContain("duration");
  });

  it("re-parses the stored cookie on the heartbeat and closes on token rotation", async () => {
    vi.useFakeTimers();
    try {
      getSessionMock.mockResolvedValue(null);
      const cookie = `${LINK_ACCESS_COOKIE}=${signLinkAccess({
        projectId: linkProjectId,
        tokenHash: HASH,
        exp: Math.floor(Date.now() / 1000) + 3600,
      })}`;
      const ws = await openSocket(linkProjectId, linkDocumentId, cookie);
      expect(ws.closed).toBeNull();
      expect(getSessionMock).toHaveBeenCalledTimes(1);
      expect((getSessionMock.mock.calls[0]![0] as { headers: Headers }).headers.get("cookie")).toBe(cookie);

      await db.update(projects).set({ shareTokenHash: NEW_HASH }).where(eq(projects.id, linkProjectId));
      await vi.advanceTimersByTimeAsync(15_000);
      await vi.waitFor(() => expect(ws.closed).not.toBeNull(), { timeout: 2_000 });

      expect(ws.closed).not.toBeNull();
      expect(ws.closed!.code).toBe(4403);
      expect(getSessionMock).toHaveBeenCalledTimes(2);
      const heartbeatHeaders = (getSessionMock.mock.calls[1]![0] as { headers: Headers }).headers;
      expect(heartbeatHeaders.get("cookie")).toBe(cookie);
    } finally {
      vi.useRealTimers();
    }
  });
});
