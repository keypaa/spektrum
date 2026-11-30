// Yjs WebSocket room — design §4, decisions 20/21.
//
// Next.js 16 has no upgrade handler of its own, so the GET route delegates the
// raw upgrade to @vercel/functions `upgradeWebSocket`. There is no persistent
// room process on serverless: each socket owns a Y.Doc loaded from Postgres,
// subscribe() gets its own bus subscriber, and the bus — not a local room —
// connects sockets that live in different function instances.
//
// Wire protocol (y-websocket compatible, hand-rolled against y-protocols):
//   [varUint messageType, varUint8Array payload] where messageType is
//   0 = sync, 1 = awareness, 3 = awareness query. Sync payloads are themselves
//   [varUint syncType, ...] with 0 = step1, 1 = step2, 2 = update.

import { randomUUID } from "node:crypto";
import { upgradeWebSocket } from "@vercel/functions";
import {
  decodeRoomBroadcast,
  encodeRoomBroadcast,
  appendUpdate,
  flushRoom,
  loadRoom,
  roomChannel,
  type RoomBroadcast,
} from "../../../../lib/yjs-store";
import {
  requireProjectAccess,
  resolvePrincipal,
  type Principal,
  type ProjectRole,
} from "../../../../lib/access";
import { errorResponse } from "../../../../auth/route-errors";
import { canUseRoom } from "../../../../lib/collab-eligibility";
import { getDocumentByIdForProject } from "../../../../lib/documents";
import { realtimeBus, type RealtimeBus } from "@spektrum/shared/realtime-bus";
import { BUDGETS, consume } from "@spektrum/shared/rate-limit";
import { createDecoder, readVarUint, readVarUint8Array } from "lib0/decoding";
import {
  createEncoder,
  toUint8Array,
  writeUint8Array,
  writeVarUint,
  writeVarUint8Array,
} from "lib0/encoding";
import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import {
  messageYjsSyncStep1,
  messageYjsSyncStep2,
  messageYjsUpdate,
  writeSyncStep1,
  writeSyncStep2,
} from "y-protocols/sync";
import * as Y from "yjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Fixed access re-check interval; link-token rotation is seen on the next beat. */
export const HEARTBEAT_MS = 15_000;
/** Vercel Hobby hard ceiling. The client reconnects and resyncs from Postgres. */
export const HOBBY_MAX_DURATION_MS = 300_000;
/** Snapshot compaction cannot be stranded by a function being frozen. */
export const MAX_BATCH_AGE_MS = 15_000;
const COMPACTION_THRESHOLD = 200;

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const MESSAGE_QUERY_AWARENESS = 3;

/** The rightmost forwarded hop is set by the platform; the leftmost is spoofable. */
function trustedHop(headers: Headers): string {
  return headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || "unknown";
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RouteContextShape = { params: Promise<{ projectId: string }> };

/** The minimal `ws` surface the handler uses (also the fake socket's shape). */
export interface RoomSocket {
  on(event: "message", listener: (data: unknown, isBinary: boolean) => void): unknown;
  on(event: "close", listener: (code: number, reason: unknown) => void): unknown;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
}

interface Session {
  socket: RoomSocket;
  doc: Y.Doc;
  awareness: Awareness;
  instance: string;
  send(frame: Uint8Array): void;
}

/** Sockets sharing this function instance; the bus handles every other one. */
const localSessions = new Map<string, Set<Session>>();

/** y-websocket wire shape: [messageSync, sync subtype, ...payload]. There is
 *  no length prefix around the sync envelope — the client's
 *  `messageHandlers[messageSync]` calls `readSyncMessage` directly on the
 *  decoder after the message type. Awareness frames DO use a length prefix
 *  (see frameAwareness), which is why only this helper appends raw bytes. */
function frameSync(sync: Uint8Array): Uint8Array {
  const encoder = createEncoder();
  writeVarUint(encoder, MESSAGE_SYNC);
  writeUint8Array(encoder, sync);
  return toUint8Array(encoder);
}

function frameAwareness(update: Uint8Array): Uint8Array {
  const encoder = createEncoder();
  writeVarUint(encoder, MESSAGE_AWARENESS);
  writeVarUint8Array(encoder, update);
  return toUint8Array(encoder);
}

function syncStep1(doc: Y.Doc): Uint8Array {
  const encoder = createEncoder();
  writeSyncStep1(encoder, doc);
  return toUint8Array(encoder);
}

function syncStep2(doc: Y.Doc, stateVector?: Uint8Array): Uint8Array {
  const encoder = createEncoder();
  writeSyncStep2(encoder, doc, stateVector);
  return toUint8Array(encoder);
}

function updateFrame(update: Uint8Array): Uint8Array {
  const inner = createEncoder();
  writeVarUint(inner, messageYjsUpdate);
  writeVarUint8Array(inner, update);
  return frameSync(toUint8Array(inner));
}

function toBytes(data: unknown): Uint8Array {
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data as Buffer[]));
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return new Uint8Array();
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function relayLocal(channel: string, frame: Uint8Array, from: Session): void {
  for (const peer of localSessions.get(channel) ?? []) {
    if (peer === from) continue;
    try {
      peer.send(frame);
    } catch {
      // One dead local socket must not break the others.
    }
  }
}

export interface RoomSocketOptions {
  projectId: string;
  documentId: string;
  /** Raw header stored at upgrade; re-parsed on every access heartbeat. */
  cookieHeader: string;
  principal: Principal;
  /** Role checked at upgrade; the same role is re-checked on every heartbeat. */
  requiredRole?: ProjectRole;
  bus?: RealtimeBus;
  heartbeatMs?: number;
  maxDurationMs?: number;
  batchAgeMs?: number;
}

/** Drives one socket from upgrade to close. Exported for the lifecycle tests. */
export async function serveRoomSocket(
  socket: RoomSocket,
  options: RoomSocketOptions,
): Promise<void> {
  const { projectId, documentId } = options;
  const channel = roomChannel(projectId, documentId);
  const instance = randomUUID();
  const bus: RealtimeBus = options.bus ?? realtimeBus;
  const doc = await loadRoom(projectId, documentId);
  const awareness = new Awareness(doc);
  const principal = options.principal;

  const user =
    principal.kind === "guest"
      ? { name: principal.displayName, color: principal.colour, colorLight: principal.colour }
      : { name: principal.id, color: "#3b82f6", colorLight: "#93c5fd" };
  awareness.setLocalStateField("user", user);

  const session: Session = {
    socket,
    doc,
    awareness,
    instance,
    send(frame) {
      socket.send(frame);
    },
  };
  const peers = localSessions.get(channel) ?? new Set<Session>();
  peers.add(session);
  localSessions.set(channel, peers);

  let closed = false;
  let pending = 0;
  let checking = false;

  async function compact(): Promise<void> {
    // Callers clear the timers on close; the final flush runs *after* `closed`
    // is set, so there is no closed guard here.
    await flushRoom(projectId, documentId);
    pending = 0;
  }

  async function publish(message: RoomBroadcast): Promise<void> {
    await bus.publish(channel, encodeRoomBroadcast(message));
  }

  /** The one durable path for editor writes (update frames and reconnect step2). */
  async function applyDurableUpdate(update: Uint8Array, origin: string): Promise<void> {
    // Guests share one anonymous budget per signed identity; registered users
    // are charged by their own session/compile budgets elsewhere.
    if (principal.kind === "guest") {
      const limited = await consume(`guest-updates:${principal.id}`, BUDGETS.guestUpdates);
      if (!limited.allowed) return;
    }
    // Durability comes first, then in-memory consistency. A bus failure is
    // isolated below so it cannot strand the local doc or its peers stale.
    await appendUpdate(projectId, documentId, update);
    Y.applyUpdate(doc, update, origin);
    relayLocal(channel, updateFrame(update), session);
    pending += 1;
    if (pending >= COMPACTION_THRESHOLD) await compact();
    try {
      await publish({ instance, kind: "update", payload: base64(update) });
    } catch {
      // Best effort: the row is committed and every local socket is current;
      // remote peers resync from Postgres on their next connection.
    }
  }

  // Every socket has its own subscriber. The bus owns the codec and passes
  // the base64 envelope through verbatim, including SSE framing safety.
  const unsubscribe = bus.subscribe(channel, (raw) => {
    const message = decodeRoomBroadcast(raw);
    if (!message || message.instance === instance) return; // drop local echoes
    const bytes = new Uint8Array(Buffer.from(message.payload, "base64"));
    if (message.kind === "update") {
      Y.applyUpdate(doc, bytes, "bus");
      relayLocal(channel, updateFrame(bytes), session);
    } else {
      applyAwarenessUpdate(awareness, bytes, "bus");
      relayLocal(channel, frameAwareness(bytes), session);
    }
  });

  async function handleMessage(frame: Uint8Array): Promise<void> {
    const decoder = createDecoder(frame);
    let messageType: number;
    try {
      messageType = readVarUint(decoder);
    } catch {
      return;
    }

    if (messageType === MESSAGE_QUERY_AWARENESS) {
      socket.send(frameAwareness(encodeAwarenessUpdate(awareness, [doc.clientID])));
      return;
    }

    if (messageType === MESSAGE_AWARENESS) {
      const update = readVarUint8Array(decoder);
      applyAwarenessUpdate(awareness, update, "socket");
      relayLocal(channel, frameAwareness(update), session);
      await publish({ instance, kind: "awareness", payload: base64(update) });
      return;
    }

    if (messageType !== MESSAGE_SYNC) return;
    // The sync subtype follows the message type directly — no length prefix.
    // Reuse the decoder at its current position so the state vector / update
    // payloads (which ARE varUint8Array-encoded by y-protocols) read correctly.
    const syncDecoder = decoder;
    const syncType = readVarUint(syncDecoder);

    if (syncType === messageYjsSyncStep1) {
      const stateVector = readVarUint8Array(syncDecoder);
      socket.send(frameSync(syncStep2(doc, stateVector)));
      return;
    }
    if (syncType !== messageYjsSyncStep2 && syncType !== messageYjsUpdate) return;

    const update = readVarUint8Array(syncDecoder);
    if (syncType === messageYjsSyncStep2) {
      // Step2 is the client's answer to our step1. In a normal handshake it
      // carries no state the server lacks. On reconnect, however, y-websocket
      // drops frames while disconnected and resends only step1 — the client's
      // step2 then carries edits the server never persisted. Those edits take
      // the durable path after the same editor check as an update frame.
      // Viewers still get their in-memory sync; they never persist a write.
      const newState = Y.diffUpdate(update, Y.encodeStateVector(doc));
      if (newState.length <= 2) {
        Y.applyUpdate(doc, update, "sync-step2");
        return;
      }
      try {
        await requireProjectAccess(principal, projectId, "editor");
      } catch {
        Y.applyUpdate(doc, update, "sync-step2");
        return;
      }
      await applyDurableUpdate(newState, "sync-step2");
      return;
    }

    // Decision 20: only a real document update needs editor access. Viewers
    // keep their sync/awareness connection; they simply cannot mutate.
    try {
      await requireProjectAccess(principal, projectId, "editor");
    } catch {
      socket.close(4403, "editor access required");
      return;
    }
    await applyDurableUpdate(update, "socket");
  }

  // Serialise message handling so persistence and publication keep wire order.
  let queue: Promise<void> = Promise.resolve();
  socket.on("message", (data) => {
    queue = queue
      .then(() => handleMessage(toBytes(data)))
      .catch(() => undefined);
  });

  async function checkAccess(): Promise<void> {
    if (checking || closed) return;
    checking = true;
    try {
      // The cookie value is unchanged by rotation — re-reading the live
      // shareTokenHash inside requireProjectAccess is what detects revocation.
      const headers = new Headers({ cookie: options.cookieHeader });
      const current = await resolvePrincipal(headers);
      try {
        await requireProjectAccess(current, projectId, options.requiredRole ?? "viewer");
      } catch {
        // A viewer still has access but the upgrade role (editor) was removed:
        // a distinct code lets the client refresh its RSC role before typing.
        try {
          await requireProjectAccess(current, projectId, "viewer");
          socket.close(4404, "role downgraded");
        } catch {
          socket.close(4403, "access revoked");
        }
      }
    } catch {
      socket.close(4403, "access revoked");
    } finally {
      checking = false;
    }
  }

  const heartbeat = setInterval(() => void checkAccess(), options.heartbeatMs ?? HEARTBEAT_MS);
  const batchTimer = setInterval(() => void compact().catch(() => undefined), options.batchAgeMs ?? MAX_BATCH_AGE_MS);
  const duration = setTimeout(
    () => socket.close(1000, "function duration limit"),
    options.maxDurationMs ?? HOBBY_MAX_DURATION_MS,
  );

  socket.on("close", () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearInterval(batchTimer);
    clearTimeout(duration);
    unsubscribe();
    peers.delete(session);
    if (peers.size === 0) localSessions.delete(channel);
    removeAwarenessStates(awareness, [doc.clientID], "close");
    void publish({
      instance,
      kind: "awareness",
      payload: base64(encodeAwarenessUpdate(awareness, [doc.clientID])),
    }).catch(() => undefined);
    void compact().catch(() => undefined);
  });

  // y-websocket's server handshake: proactively send step1 + step2, then let
  // the client answer step1 with its own step2. Awareness is ephemeral.
  socket.send(frameSync(syncStep1(doc)));
  socket.send(frameSync(syncStep2(doc)));
  socket.send(frameAwareness(encodeAwarenessUpdate(awareness, [doc.clientID])));
}

export async function GET(request: Request, context: RouteContextShape): Promise<Response> {
  try {
    const { projectId } = await context.params;
    const room = new URL(request.url).searchParams.get("room");
    if (!room) return new Response("missing room", { status: 400 });
    const parts = room.split(":");
    if (parts.length !== 2 || parts[0] !== projectId || !UUID_RE.test(parts[1]!)) {
      return new Response("invalid room", { status: 400 });
    }

    const documentId = parts[1]!;
    const limited = await consume(`ws-connect:${trustedHop(request.headers)}`, BUDGETS.wsConnect);
    if (!limited.allowed) {
      return new Response("too many requests", {
        status: 429,
        headers: { "retry-after": String(Math.max(1, Math.ceil(limited.retryAfterMs / 1000))) },
      });
    }
    const principal = await resolvePrincipal(request.headers);
    const access = await requireProjectAccess(principal, projectId, "viewer");
    // The room name is client-supplied: never let a blob-backed or binary
    // document open a Yjs room (decision 21). Checked only after access is
    // proven, so an unauthenticated caller cannot probe document eligibility.
    const document = await getDocumentByIdForProject(projectId, documentId);
    if (!document || !canUseRoom(document)) {
      return new Response("ineligible room", { status: 400 });
    }
    // Stored verbatim: the session/link cookie is re-parsed on each heartbeat.
    const cookieHeader = request.headers.get("cookie") ?? "";

    return await upgradeWebSocket(
      (ws) =>
        serveRoomSocket(ws as unknown as RoomSocket, {
          projectId,
          documentId,
          cookieHeader,
          principal: principal!,
          requiredRole: access.role,
        }),
      { maxPayload: 256 * 1024 },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
