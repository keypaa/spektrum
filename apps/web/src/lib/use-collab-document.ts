"use client";

// The browser half of the Yjs room (design §4). One Y.Doc + one
// y-websocket-compatible provider + one Awareness + one MonacoBinding per
// active document. The hook deliberately owns no HTTP save path: Yjs updates
// are the only text writes on a room-backed document.

import { useCallback, useEffect, useRef, useState } from "react";
import { Awareness } from "y-protocols/awareness";
import { WebsocketProvider } from "y-websocket";
import { MonacoBinding } from "y-monaco";
import * as Y from "yjs";
import { diffChars } from "diff";
import {
  applyHunks as applyHunksToText,
  type DiffHunk,
} from "@spektrum/shared/ai/diff";
import {
  collabRoomName,
  ROOM_TEXT_KEY,
} from "./collab-room";
import {
  getMonacoBindingTarget,
  subscribeMonacoBindingTarget,
  type MonacoBindingTarget,
} from "@/editor/monaco-bridge";

export type CollabStatus = "connected" | "reconnecting" | "offline";

export interface CollabParticipant {
  name: string;
  colour: string;
}

export interface UseCollabDocumentOptions {
  projectId: string;
  documentId: string;
  enabled: boolean;
  /** Viewers receive sync + awareness but never mutate the room. */
  readOnly: boolean;
  /** Identity published in awareness; a colour is derived when omitted. */
  user?: { name: string; colour?: string };
  /** Terminal socket close (e.g. 4404 role downgrade) reported to the shell. */
  onClose?: (event: { code: number; reason: string }) => void;
}

export interface CollabDocumentHandle {
  getText(): string;
  loadText(text: string): void;
  writeText(text: string): void;
  applyHunks(hunks: DiffHunk[]): void;
  awareness: Awareness | null;
  status: CollabStatus;
}

interface Runtime {
  doc: Y.Doc;
  text: Y.Text;
  provider: WebsocketProvider;
  awareness: Awareness;
  binding: MonacoBinding | null;
  target: MonacoBindingTarget | null;
  cursorDispose: { dispose(): void } | null;
}

const FALLBACK_COLOUR = "#6366f1";

/** Stable per-name colour so a participant looks the same on every client. */
export function colourForName(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue} 65% 45%)`;
}

/** Map every awareness client with a `user` field to a presence avatar. */
export function participantsFromAwareness(
  awareness: Awareness | null,
): CollabParticipant[] {
  if (!awareness) return [];
  const participants: CollabParticipant[] = [];
  awareness.getStates().forEach((state) => {
    const user = state.user as
      | { name?: unknown; color?: unknown; colour?: unknown }
      | undefined;
    if (!user || typeof user.name !== "string") return;
    const colour =
      typeof user.color === "string"
        ? user.color
        : typeof user.colour === "string"
          ? user.colour
          : FALLBACK_COLOUR;
    participants.push({ name: user.name, colour });
  });
  return participants;
}

/** Live presence list for the sidebar and the Share dialog. */
export function useAwarenessParticipants(
  awareness: Awareness | null,
): CollabParticipant[] {
  const [participants, setParticipants] = useState<CollabParticipant[]>(() =>
    participantsFromAwareness(awareness),
  );
  useEffect(() => {
    if (!awareness) {
      setParticipants([]);
      return;
    }
    const update = () => setParticipants(participantsFromAwareness(awareness));
    update();
    awareness.on("change", update);
    return () => awareness.off("change", update);
  }, [awareness]);
  return participants;
}

/**
 * Bind the active document's Y.Text to Monaco and the room socket.
 *
 * `enabled` is false on solo projects and on binary previews: no socket, no
 * Y.Doc and no binding are created there, so the legacy autosave path stays
 * the only writer. When a viewer is connected, every write helper is a no-op
 * (the server rejects viewer update frames too).
 */
export function useCollabDocument({
  projectId,
  documentId,
  enabled,
  readOnly,
  user,
  onClose,
}: UseCollabDocumentOptions): CollabDocumentHandle {
  const runtimeRef = useRef<Runtime | null>(null);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const userRef = useRef(user);
  userRef.current = user;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [awareness, setAwareness] = useState<Awareness | null>(null);
  const [status, setStatus] = useState<CollabStatus>(
    enabled ? "reconnecting" : "offline",
  );

  useEffect(() => {
    if (!enabled || !projectId || !documentId) {
      runtimeRef.current = null;
      setAwareness(null);
      setStatus("offline");
      return;
    }

    setStatus("reconnecting");
    const doc = new Y.Doc();
    const text = doc.getText(ROOM_TEXT_KEY);
    // y-websocket builds `${serverUrl}/${roomname}?${params}`. The route reads
    // `/api/realtime/<projectId>?room=<projectId>:<documentId>`.
    const scheme =
      typeof window !== "undefined" && window.location.protocol === "https:"
        ? "wss:"
        : "ws:";
    const base = `${scheme}//${window.location.host}/api/realtime`;
    const roomAwareness = new Awareness(doc);
    const provider = new WebsocketProvider(base, projectId, doc, {
      params: { room: collabRoomName(projectId, documentId) },
      awareness: roomAwareness,
      // y-websocket keys BroadcastChannel by roomname alone, which here is
      // the project id: two tabs editing different documents would splice
      // each other's text into the wrong Y.Doc. The server already fans out
      // every room, so cross-tab BC is both redundant and harmful.
      disableBc: true,
    });
    const identity = userRef.current;
    if (identity?.name) {
      const colour = identity.colour ?? colourForName(identity.name);
      roomAwareness.setLocalStateField("user", {
        name: identity.name,
        color: colour,
        colorLight: colour,
      });
    }

    const runtime: Runtime = {
      doc,
      text,
      provider,
      awareness: roomAwareness,
      binding: null,
      target: null,
      cursorDispose: null,
    };
    runtimeRef.current = runtime;
    setAwareness(roomAwareness);

    // The socket opening is not a completed handshake: the server still has
    // to answer sync step 1. Only `synced` means the local doc matches the
    // persisted room, so a reconnect stays "reconnecting" until then.
    const onStatus = (event: { status: string }) => {
      if (event.status === "disconnected" || event.status === "connecting") {
        setStatus("reconnecting");
      } else if (event.status === "connected") {
        setStatus(provider.synced ? "connected" : "reconnecting");
      }
    };
    const onSync = (synced: boolean) =>
      setStatus(synced ? "connected" : "reconnecting");
    // y-websocket emits `closed` with [closeEvent, provider] only for terminal
    // closes (4000-4999). Tests may pass the event directly; accept both.
    const onClosed = (detail: unknown) => {
      setStatus("offline");
      const event = Array.isArray(detail) ? detail[0] : detail;
      if (!event || typeof event !== "object") return;
      const code = (event as { code?: unknown }).code;
      if (typeof code !== "number") return;
      onCloseRef.current?.({
        code,
        reason: String((event as { reason?: unknown }).reason ?? ""),
      });
    };
    provider.on("status", onStatus);
    provider.on("sync", onSync);
    provider.on("closed", onClosed);

    // Monaco is mounted dynamically, so the binding target can arrive after
    // this effect and changes on every tab swap. Rebind in both cases.
    const bindTarget = () => {
      if (runtimeRef.current !== runtime) return;
      const target = getMonacoBindingTarget();
      if (target === runtime.target) return;
      runtime.cursorDispose?.dispose();
      runtime.binding?.destroy();
      runtime.binding = null;
      runtime.cursorDispose = null;
      runtime.target = target;
      if (!target) return;
      runtime.binding = new MonacoBinding(
        text,
        target.model,
        new Set([target.editor]),
        roomAwareness,
      );
      // y-monaco publishes the relative selection for remote decorations;
      // this absolute line/column is for presence UIs and SyncTeX-style
      // "where is everyone" indicators.
      const disposable = target.editor.onDidChangeCursorPosition((event) => {
        roomAwareness.setLocalStateField("cursor", {
          line: event.position.lineNumber,
          column: event.position.column,
        });
      });
      runtime.cursorDispose = disposable ?? null;
    };
    bindTarget();
    const unsubscribeTarget = subscribeMonacoBindingTarget(bindTarget);

    return () => {
      unsubscribeTarget();
      provider.off("status", onStatus);
      provider.off("sync", onSync);
      provider.off("closed", onClosed);
      runtime.cursorDispose?.dispose();
      runtime.binding?.destroy();
      provider.destroy();
      if (runtimeRef.current === runtime) runtimeRef.current = null;
      setAwareness(null);
    };
  }, [enabled, projectId, documentId]);

  /** Replace the whole Y.Text. Called inside a transaction so peers see one
   *  update and MonacoBinding sees a single delta. */
  const replaceText = useCallback((next: string, origin: string) => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    runtime.doc.transact(() => {
      runtime.text.delete(0, runtime.text.length);
      if (next) runtime.text.insert(0, next);
    }, origin);
  }, []);

  const getText = useCallback(
    () => runtimeRef.current?.text.toString() ?? "",
    [],
  );

  /** Show server content before the first sync frame lands. A room that has
   *  already synced (or that a peer has filled) is never seeded: doing so
   *  would duplicate the peer's text in the CRDT. */
  const loadText = useCallback(
    (text: string) => {
      const runtime = runtimeRef.current;
      if (!runtime || readOnlyRef.current || runtime.provider.synced) return;
      if (runtime.text.length > 0) return;
      replaceText(text, "load");
    },
    [replaceText],
  );

  /** Local write — the one path AI hunk acceptance uses on a room document. */
  const writeText = useCallback(
    (text: string) => {
      if (readOnlyRef.current) return;
      replaceText(text, "local");
    },
    [replaceText],
  );

  /** Apply hunks as targeted Y.Text range edits in one transaction.
   *  Both the read and the hunk validation happen inside the transaction, so
   *  a peer edit landing between the proposal being computed and this call
   *  is never replaced by a stale snapshot: `applyHunksToText` throws if the
   *  hunk context no longer matches, and only the changed character ranges
   *  (from the char diff against its result) are written to Y.Text. */
  const applyHunks = useCallback((hunks: DiffHunk[]) => {
    if (readOnlyRef.current) return;
    const runtime = runtimeRef.current;
    if (!runtime) return;
    runtime.doc.transact(() => {
      const current = runtime.text.toString();
      const next = applyHunksToText(current, hunks);
      if (current === next) return;

      const parts = diffChars(current, next);
      const edits: Array<{ offset: number; remove: number; insert: string }> = [];
      let offset = 0;
      for (let index = 0; index < parts.length; ) {
        const part = parts[index]!;
        if (part.added) {
          edits.push({ offset, remove: 0, insert: part.value });
          index += 1;
        } else if (part.removed) {
          // jsdiff emits removed runs before the added run that replaces them.
          let insert = "";
          let cursor = index + 1;
          while (cursor < parts.length && parts[cursor]!.added) {
            insert += parts[cursor]!.value;
            cursor += 1;
          }
          edits.push({ offset, remove: part.value.length, insert });
          offset += part.value.length;
          index = cursor;
        } else {
          offset += part.value.length;
          index += 1;
        }
      }
      // Right-to-left so earlier offsets stay valid after each edit.
      for (const edit of edits.reverse()) {
        if (edit.remove) runtime.text.delete(edit.offset, edit.remove);
        if (edit.insert) runtime.text.insert(edit.offset, edit.insert);
      }
    }, "ai");
  }, []);

  return { getText, loadText, writeText, applyHunks, awareness, status };
}

// Re-exported for callers that only need the shared key constant.
export { ROOM_TEXT_KEY };
