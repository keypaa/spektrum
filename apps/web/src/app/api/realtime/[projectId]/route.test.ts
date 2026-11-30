import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDecoder, readVarUint, readVarUint8Array } from "lib0/decoding";
import {
  createEncoder,
  toUint8Array,
  writeUint8Array,
  writeVarUint,
  writeVarUint8Array,
} from "lib0/encoding";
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
import { BUDGETS } from "@spektrum/shared/rate-limit";

const getSessionMock = vi.hoisted(() =>
  vi.fn(async (_args: { headers: Headers }) => null as { user: { id: string; role: string } } | null),
);
const upgradeMock = vi.hoisted(() => vi.fn());
const publishMock = vi.hoisted(() => vi.fn(async (_channel: string, _payload: string) => {}));
const subscribeMock = vi.hoisted(() => vi.fn(() => () => {}));
const consumeMock = vi.hoisted(() =>
  vi.fn(async (_key: string, _budget: unknown) => ({ allowed: true, retryAfterMs: 0 })),
);

vi.mock("../../../../auth/auth", () => ({ auth: { api: { getSession: getSessionMock } } }));
vi.mock("@vercel/functions", () => ({ upgradeWebSocket: upgradeMock }));
vi.mock("@spektrum/shared/realtime-bus", () => ({
  realtimeBus: { publish: publishMock, subscribe: subscribeMock },
}));
vi.mock("@spektrum/shared/rate-limit", async (io) => ({
  ...(await io<typeof import("@spektrum/shared/rate-limit")>()),
  consume: consumeMock,
}));

import {
  LINK_ACCESS_COOKIE,
  signLinkAccess,
} from "../../../../lib/access";
import { flushProject, ROOM_TEXT_KEY, roomText } from "../../../../lib/yjs-store";
import { buildProjectExport } from "../../../../lib/export/build-export";
import { readZip } from "../../../../lib/import/zip";
import { GET, serveRoomSocket } from "./route";

const OWNER = `rt-owner-${randomUUID()}`;
const VIEWER = `rt-viewer-${randomUUID()}`;
const EDITOR = `rt-editor-${randomUUID()}`;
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

// y-websocket wire shape: [messageSync varUint, sync subtype, ...payload].
// There is NO length prefix around the sync envelope — the real client calls
// readSyncMessage directly on the decoder after the message type.
function frameSync(sync: Uint8Array): Uint8Array {
  const e = createEncoder();
  writeVarUint(e, 0);
  writeUint8Array(e, sync);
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
  const inner = createEncoder();
  writeVarUint(inner, messageYjsUpdate);
  writeVarUint8Array(inner, update);
  return frameSync(toUint8Array(inner));
}

function innerSyncType(frame: Uint8Array): number {
  const d = createDecoder(frame);
  readVarUint(d); // messageSync
  return readVarUint(d); // sync subtype
}

function isSyncMessage(frame: Uint8Array, innerType: number): boolean {
  const d = createDecoder(frame);
  if (readVarUint(d) !== 0) return false;
  return readVarUint(d) === innerType;
}

function syncPayload(frame: Uint8Array, innerType: number): Uint8Array {
  const d = createDecoder(frame);
  readVarUint(d); // messageSync
  expect(readVarUint(d)).toBe(innerType);
  return readVarUint8Array(d);
}

function textUpdate(text: string, doc = new Y.Doc()): Uint8Array {
  const ytext = doc.getText(ROOM_TEXT_KEY);
  ytext.insert(ytext.length, text);
  return Y.encodeStateAsUpdate(doc);
}

async function updateRows(documentId: string, targetProject = projectId) {
  return db
    .select()
    .from(yjsUpdates)
    .where(and(eq(yjsUpdates.projectId, targetProject), eq(yjsUpdates.documentId, documentId)))
    .orderBy(yjsUpdates.id);
}

async function openSocket(
  targetProject: string,
  docId: string,
  cookie?: string,
  extraHeaders: Record<string, string> = {},
): Promise<FakeSocket> {
  const headers = new Headers({ ...(cookie ? { cookie } : {}), ...extraHeaders });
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
    { id: EDITOR, email: `${EDITOR}@test.local`, name: "Editor" },
  ]);
  const [row] = await db
    .insert(projects)
    .values({ ownerId: OWNER, name: "Realtime", generalAccess: "invited" })
    .returning({ id: projects.id });
  projectId = row!.id;
  await db.insert(projectMembers).values([
    { projectId, userId: VIEWER, role: "viewer" },
    { projectId, userId: EDITOR, role: "editor" },
  ]);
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
  consumeMock.mockReset();
  consumeMock.mockResolvedValue({ allowed: true, retryAfterMs: 0 });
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
  await db.delete(users).where(inArray(users.id, [OWNER, VIEWER, EDITOR]));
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

  it("429s a socket upgrade when the connect budget is exhausted", async () => {
    consumeMock.mockResolvedValueOnce({ allowed: false, retryAfterMs: 12_000 });
    const request = new Request(
      `http://localhost/api/realtime/${projectId}?room=${projectId}:${documentId}`,
      { headers: { "x-forwarded-for": "198.51.100.99, 203.0.113.9" } },
    );
    const res = await GET(request, {
      params: Promise.resolve({ projectId }),
    } as Parameters<typeof GET>[1]);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("12");
    expect(upgradeMock).not.toHaveBeenCalled();
    // The rightmost hop is added by the platform; the leftmost is spoofable.
    expect(consumeMock).toHaveBeenCalledWith("ws-connect:203.0.113.9", BUDGETS.wsConnect);
  });

  it("counts a socket upgrade against the trusted hop even when allowed", async () => {
    await openSocket(projectId, documentId, undefined, {
      "x-forwarded-for": "1.1.1.1, 203.0.113.9",
    });
    expect(consumeMock).toHaveBeenCalledWith("ws-connect:203.0.113.9", BUDGETS.wsConnect);
  });

  it("drops guest updates when the guest burst budget is exhausted", async () => {
    const value = signLinkAccess({
      projectId: linkProjectId,
      tokenHash: HASH,
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const guestId = `guest-${createHash("sha256").update(value).digest("hex").slice(0, 24)}`;
    consumeMock.mockImplementation(async (key: string) => ({
      allowed: !key.startsWith("guest-updates:"),
      retryAfterMs: 0,
    }));
    getSessionMock.mockResolvedValue(null);
    const ws = await openSocket(linkProjectId, linkDocumentId, `${LINK_ACCESS_COOKIE}=${value}`);

    send(ws, updateFrame(textUpdate("guest burst")));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(consumeMock).toHaveBeenCalledWith(`guest-updates:${guestId}`, BUDGETS.guestUpdates);
    expect(await updateRows(linkDocumentId, linkProjectId)).toHaveLength(0);
    expect(
      publishMock.mock.calls.some((c) => {
        const envelope = JSON.parse(Buffer.from(c[1] as string, "base64").toString("utf8")) as {
          kind: string;
        };
        return envelope.kind === "update";
      }),
    ).toBe(false);
    expect(ws.closed).toBeNull();
  });

  it("does not charge a signed-in editor update to the guest budget", async () => {
    const ws = await openSocket(projectId, documentId);
    send(ws, updateFrame(textUpdate("editor write")));
    await vi.waitFor(async () => expect(await updateRows(documentId)).toHaveLength(1));
    expect(
      consumeMock.mock.calls.some(([key]) => String(key).startsWith("guest-updates:")),
    ).toBe(false);
  });

  it("refuses rooms for blob-backed and binary documents", async () => {
    getSessionMock.mockResolvedValue({ user: { id: OWNER, role: "owner" } });
    const [blob] = await db
      .insert(documents)
      .values({ projectId, path: "blob.tex", kind: "tex", content: null, blobKey: "p1/blob.tex" })
      .returning({ id: documents.id });
    const [image] = await db
      .insert(documents)
      .values({ projectId, path: "pic.png", kind: "img", content: null, blobKey: null })
      .returning({ id: documents.id });

    try {
      for (const id of [blob!.id, image!.id]) {
        const res = await GET(
          new Request(`http://localhost/api/realtime/${projectId}?room=${projectId}:${id}`),
          { params: Promise.resolve({ projectId }) } as Parameters<typeof GET>[1],
        );
        expect(res.status).toBe(400);
      }
      expect(upgradeMock).not.toHaveBeenCalled();
    } finally {
      // Keep this project's export fixture blob-free for the durability test.
      await db.delete(documents).where(inArray(documents.id, [blob!.id, image!.id]));
    }
  });

  it("checks access before document eligibility for an anonymous caller", async () => {
    getSessionMock.mockResolvedValue(null);
    const res = await GET(
      new Request(`http://localhost/api/realtime/${projectId}?room=${projectId}:${documentId}`),
      { params: Promise.resolve({ projectId }) } as Parameters<typeof GET>[1],
    );
    expect(res.status).toBe(401);
    expect(upgradeMock).not.toHaveBeenCalled();
  });

  it("sync step 1 answers with stored state and a no-op step2 is not persisted", async () => {
    const ws = await openSocket(projectId, documentId);
    expect(ws.sent.some((m) => innerSyncType(m) === messageYjsSyncStep1)).toBe(true);
    expect(ws.sent.some((m) => innerSyncType(m) === messageYjsSyncStep2)).toBe(true);

    // A normal handshake: the client's step2 contains no state the server
    // lacks, so it must not create a needless durability row or publish.
    const server = await import("../../../../lib/yjs-store").then((m) =>
      m.loadRoom(projectId, documentId),
    );
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const before = ws.sent.length;
    send(ws, frameSync(syncStep1(new Y.Doc())));
    await vi.waitFor(() => expect(ws.sent.length).toBeGreaterThan(before));
    expect(innerSyncType(ws.sent.at(-1)!)).toBe(messageYjsSyncStep2);
    const applied = new Y.Doc();
    Y.applyUpdate(applied, syncPayload(ws.sent.at(-1)!, messageYjsSyncStep2));
    expect(applied.getText(ROOM_TEXT_KEY).toString()).toBe("server text");

    const afterHandshake = ws.sent.length;
    send(ws, frameSync(syncStep2(client, Y.encodeStateVector(server))));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await updateRows(documentId)).toHaveLength(0);
    expect(ws.sent.length).toBe(afterHandshake);
  });

  it("an editor reconnect step2 with peer-unknown state survives flushRoom and reaches export", async () => {
    const ws = await openSocket(projectId, documentId);
    const published: string[] = [];
    publishMock.mockImplementation(async (_channel: string, payload: string) => {
      const envelope = JSON.parse(Buffer.from(payload, "base64").toString("utf8")) as {
        kind: string;
        payload: string;
      };
      if (envelope.kind === "update") published.push(envelope.payload);
    });

    // y-websocket drops frames while the socket is down. On reconnect it sends
    // only step1; our answer gives it a step2 carrying edits the server never
    // saw. Those edits must take the same durable path as an update frame.
    const server = await import("../../../../lib/yjs-store").then((m) =>
      m.loadRoom(projectId, documentId),
    );
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const text = client.getText(ROOM_TEXT_KEY);
    text.insert(text.length, " typed while offline");

    send(ws, frameSync(syncStep2(client)));
    await vi.waitFor(async () => expect(await updateRows(documentId)).toHaveLength(1));
    const [row] = await updateRows(documentId);
    const replay = new Y.Doc();
    Y.applyUpdate(replay, Y.encodeStateAsUpdate(server));
    Y.applyUpdate(replay, new Uint8Array(row!.update));
    expect(replay.getText(ROOM_TEXT_KEY).toString()).toBe("server text typed while offline");
    await vi.waitFor(() => expect(published).toHaveLength(1));

    // Compaction must fold the step2 row into the snapshot, not rebuild from
    // the stale documents.content seed.
    const { flushRoom } = await import("../../../../lib/yjs-store");
    await flushRoom(projectId, documentId);
    expect(await updateRows(documentId)).toHaveLength(0);
    expect(await roomText(projectId, documentId)).toBe("server text typed while offline");

    // The projection barrier and the export both read documents.content.
    await flushProject(projectId);
    const [stored] = await db
      .select({ content: documents.content })
      .from(documents)
      .where(eq(documents.id, documentId));
    expect(stored!.content).toBe("server text typed while offline");
    const zipped = await buildProjectExport(OWNER, projectId);
    const exported = readZip(zipped!.bytes)
      .map((entry) => new TextDecoder().decode(entry.data))
      .join("\n");
    expect(exported).toContain("server text typed while offline");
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

  it("closes with 4404 when an editor is downgraded to viewer but keeps access", async () => {
    vi.useFakeTimers();
    try {
      getSessionMock.mockResolvedValue({ user: { id: EDITOR, role: "member" } });
      const ws = await openSocket(projectId, documentId);
      expect(ws.closed).toBeNull();

      await db
        .update(projectMembers)
        .set({ role: "viewer" })
        .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, EDITOR)));
      await vi.advanceTimersByTimeAsync(15_000);
      await vi.waitFor(() => expect(ws.closed).not.toBeNull(), { timeout: 2_000 });

      expect(ws.closed!.code).toBe(4404);
      expect(ws.closed!.reason).toContain("role");
    } finally {
      await db
        .update(projectMembers)
        .set({ role: "editor" })
        .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, EDITOR)));
      vi.useRealTimers();
    }
  });

  it("closes with 4403 when a signed-in editor loses all project access", async () => {
    vi.useFakeTimers();
    try {
      getSessionMock.mockResolvedValue({ user: { id: EDITOR, role: "member" } });
      const ws = await openSocket(projectId, documentId);
      await db
        .delete(projectMembers)
        .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, EDITOR)));
      await vi.advanceTimersByTimeAsync(15_000);
      await vi.waitFor(() => expect(ws.closed).not.toBeNull(), { timeout: 2_000 });
      expect(ws.closed!.code).toBe(4403);
    } finally {
      await db.insert(projectMembers).values({ projectId, userId: EDITOR, role: "editor" });
      vi.useRealTimers();
    }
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
