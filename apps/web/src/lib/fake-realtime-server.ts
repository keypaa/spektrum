// Test-only in-process stand-in for the `/api/realtime/<project>?room=...`
// Yjs handshake. It mirrors the PRODUCTION server route's framing byte-for-byte
// (including its `frameSync` envelope) so tests exercise the real wire
// protocol with the REAL `y-websocket` WebsocketProvider.

import * as Y from "yjs";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import { readSyncMessage } from "y-protocols/sync";
import { ROOM_TEXT_KEY } from "./collab-room";

export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;
export const MESSAGE_QUERY_AWARENESS = 3;
const SYNC_STEP1 = 0;

/** The subset of the DOM WebSocket API y-websocket actually uses. */
export interface FakeSocket {
  readonly url: string;
  readyState: number;
  readonly OPEN: number;
  binaryType: string;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: Uint8Array }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: Uint8Array): void;
  close(): void;
}

/** Production `frameSync`: an outer message type + a length-prefixed envelope. */
function productionFrameSync(sync: Uint8Array): Uint8Array {
  const outer = encoding.createEncoder();
  encoding.writeVarUint(outer, MESSAGE_SYNC);
  const prefix = encoding.toUint8Array(outer);
  const frame = new Uint8Array(prefix.length + sync.length);
  frame.set(prefix, 0);
  frame.set(sync, prefix.length);
  return frame;
}

/**
 * Deterministic fake server. Every observation is a plain counter/list so a
 * test can assert what actually crossed the wire ("did the server process the
 * client's sync step 1?"), not merely what a mock was told to do.
 */
export class FakeRealtimeServer {
  readonly doc = new Y.Doc();
  readonly awareness: Awareness;
  readonly sockets: FakeSocket[] = [];
  readonly openedUrls: string[] = [];
  readonly receivedFrames: Uint8Array[] = [];
  readonly receivedMessageTypes: number[] = [];
  /** Counts only sync step1 frames the server actually parsed, as the route does. */
  processedSyncStep1 = 0;
  processedUpdates = 0;

  constructor(text = "hello from room") {
    this.doc.getText(ROOM_TEXT_KEY).insert(0, text);
    this.awareness = new Awareness(this.doc);
    this.awareness.setLocalStateField("user", {
      name: "Server",
      color: "#0088ff",
    });
  }

  /** A WebSocket constructor that routes every socket into this server. */
  websocketPolyfill(): new (
    url: string,
    protocols?: string | string[],
  ) => FakeSocket {
    const trackSocket = (socket: FakeSocket, url: string) => {
      this.sockets.push(socket);
      this.openedUrls.push(url);
    };
    const handleFrame = (socket: FakeSocket, bytes: Uint8Array) =>
      this.onFrame(socket, bytes);
    return class FakeWebSocket implements FakeSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;

      readonly CONNECTING = 0;
      readonly OPEN = 1;
      readonly CLOSING = 2;
      readonly CLOSED = 3;
      binaryType = "arraybuffer";
      readyState = 0;
      onopen: ((event: unknown) => void) | null = null;
      onmessage: ((event: { data: Uint8Array }) => void) | null = null;
      onclose: ((event: { code: number; reason: string }) => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;

      constructor(
        readonly url: string,
        readonly protocols?: string | string[],
      ) {
        trackSocket(this, url);
        // Handlers are attached synchronously by WebsocketProvider's
        // `setupWS`; opening in a microtask models a real network open and
        // guarantees the provider is listening when the socket opens.
        queueMicrotask(() => {
          if (this.readyState !== FakeWebSocket.CONNECTING) return;
          this.readyState = FakeWebSocket.OPEN;
          this.onopen?.({ target: this });
        });
      }

      send(data: Uint8Array): void {
        const bytes =
          data instanceof Uint8Array
            ? data
            : new Uint8Array(data as unknown as ArrayBuffer);
        handleFrame(this, bytes);
      }

      close(): void {
        this.readyState = FakeWebSocket.CLOSED;
        this.onclose?.({ code: 1000, reason: "client closed" });
      }
    };
  }

  private onFrame(socket: FakeSocket, bytes: Uint8Array): void {
    this.receivedFrames.push(bytes);
    const decoder = decoding.createDecoder(bytes);
    let messageType: number;
    try {
      messageType = decoding.readVarUint(decoder);
    } catch {
      return;
    }
    this.receivedMessageTypes.push(messageType);

    if (messageType === MESSAGE_QUERY_AWARENESS) {
      this.sendAwareness(socket);
      return;
    }
    if (messageType === MESSAGE_AWARENESS) return;

    if (messageType !== MESSAGE_SYNC) return;
    // Exactly what the production route does: read a length-prefixed envelope.
    let sync: Uint8Array;
    try {
      sync = decoding.readVarUint8Array(decoder);
    } catch {
      return;
    }
    const syncDecoder = decoding.createDecoder(sync);
    let syncType: number;
    try {
      syncType = decoding.readVarUint(syncDecoder);
    } catch {
      // The route's socket handler swallows this error too.
      return;
    }
    const answer = encoding.createEncoder();
    if (syncType === SYNC_STEP1) {
      this.processedSyncStep1 += 1;
      readSyncMessage(decoding.createDecoder(sync), answer, this.doc, this);
      const reply = encoding.toUint8Array(answer);
      if (reply.length > 1) this.deliver(socket, productionFrameSync(reply));
      this.sendAwareness(socket);
    } else {
      this.processedUpdates += 1;
      readSyncMessage(decoding.createDecoder(sync), answer, this.doc, this);
    }
  }

  private sendAwareness(socket: FakeSocket): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(
      encoder,
      encodeAwarenessUpdate(
        this.awareness,
        Array.from(this.awareness.getStates().keys()),
      ),
    );
    this.deliver(socket, encoding.toUint8Array(encoder));
  }

  private deliver(socket: FakeSocket, bytes: Uint8Array): void {
    socket.onmessage?.({ data: bytes });
  }

  destroy(): void {
    this.awareness.destroy();
    this.doc.destroy();
  }
}
