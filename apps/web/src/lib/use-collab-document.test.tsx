// @vitest-environment jsdom
//
// The published y-monaco@0.1.6 imports a deep Monaco path that monaco-editor
// 0.57's exports map rewrites into a nonexistent file (the browser bundle is
// fixed with a webpack alias in next.config.ts). The fake binding below is a
// faithful, small stand-in for MonacoBinding's two-way text bridge: it is
// driven by real Yjs deltas and real Awareness state, so the hook's wiring —
// not a save path — is what these tests exercise.

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  Awareness,
} from "y-protocols/awareness";
import { setMonacoBindingTarget } from "@/editor/monaco-bridge";
import type { MonacoBindingTarget } from "@/editor/monaco-bridge";
import { ROOM_TEXT_KEY } from "./collab-room";
import {
  participantsFromAwareness,
  useAwarenessParticipants,
  useCollabDocument,
  type UseCollabDocumentOptions,
} from "./use-collab-document";

const harness = vi.hoisted(() => {
  type Change = { rangeOffset: number; rangeLength: number; text: string };
  type Edit = { range: { startOffset: number; endOffset: number }; text: string };

  class FakeModel {
    value = "";
    private changeListeners = new Set<(event: { changes: Change[] }) => void>();
    private disposeListeners = new Set<() => void>();

    getValue(): string {
      return this.value;
    }

    setValue(next: string): void {
      this.applyEdits([
        { range: { startOffset: 0, endOffset: this.value.length }, text: next },
      ]);
    }

    applyEdits(edits: Edit[]): void {
      const changes: Change[] = [];
      for (const edit of [...edits].sort(
        (a, b) => b.range.startOffset - a.range.startOffset,
      )) {
        const start = Math.min(edit.range.startOffset, this.value.length);
        const end = Math.min(edit.range.endOffset, this.value.length);
        changes.push({
          rangeOffset: start,
          rangeLength: end - start,
          text: edit.text,
        });
        this.value = this.value.slice(0, start) + edit.text + this.value.slice(end);
      }
      for (const listener of [...this.changeListeners]) listener({ changes });
    }

    getPositionAt(offset: number): { lineNumber: number; column: number } {
      const before = this.value.slice(0, offset);
      const lines = before.split("\n");
      return { lineNumber: lines.length, column: lines[lines.length - 1]!.length + 1 };
    }

    onDidChangeContent(listener: (event: { changes: Change[] }) => void) {
      this.changeListeners.add(listener);
      return { dispose: () => this.changeListeners.delete(listener) };
    }

    onWillDispose(listener: () => void) {
      this.disposeListeners.add(listener);
      return { dispose: () => this.disposeListeners.delete(listener) };
    }
  }

  class FakeEditor {
    cursorListeners = new Set<(event: { position: { lineNumber: number; column: number } }) => void>();
    selectionListeners = new Set<() => void>();
    selection: { anchor: number; head: number } | null = null;

    constructor(readonly model: FakeModel) {}

    getModel() {
      return this.model;
    }

    onDidChangeCursorPosition(
      listener: (event: { position: { lineNumber: number; column: number } }) => void,
    ) {
      this.cursorListeners.add(listener);
      return { dispose: () => this.cursorListeners.delete(listener) };
    }

    onDidChangeCursorSelection(listener: () => void) {
      this.selectionListeners.add(listener);
      return { dispose: () => this.selectionListeners.delete(listener) };
    }

    getSelection() {
      return this.selection;
    }

    moveCursor(lineNumber: number, column: number): void {
      for (const listener of [...this.cursorListeners]) listener({ position: { lineNumber, column } });
    }
  }

  class FakeMonacoBinding {
    static instances: FakeMonacoBinding[] = [];
    private syncing = false;
    private observer: (event: Y.YTextEvent) => void;
    private disposables: Array<{ dispose(): unknown }> = [];

    constructor(
      readonly ytext: Y.Text,
      readonly model: FakeModel,
      readonly editors: Set<FakeEditor>,
      readonly awareness: unknown,
    ) {
      if (model.getValue() !== ytext.toString()) model.setValue(ytext.toString());
      this.observer = (event) => {
        if (this.syncing) return;
        this.syncing = true;
        try {
          let index = 0;
          const edits: Edit[] = [];
          for (const op of event.delta) {
            if (op.retain !== undefined) index += op.retain;
            else if (op.insert !== undefined) {
              edits.push({
                range: { startOffset: index, endOffset: index },
                text: String(op.insert),
              });
              index += String(op.insert).length;
            } else if (op.delete !== undefined) {
              edits.push({
                range: { startOffset: index, endOffset: index + op.delete },
                text: "",
              });
            }
          }
          model.applyEdits(edits);
        } finally {
          this.syncing = false;
        }
      };
      ytext.observe(this.observer);
      this.disposables.push(
        model.onDidChangeContent(({ changes }) => {
          if (this.syncing) return;
          this.syncing = true;
          try {
            ytext.doc!.transact(() => {
              for (const change of [...changes].sort(
                (a, b) => b.rangeOffset - a.rangeOffset,
              )) {
                ytext.delete(change.rangeOffset, change.rangeLength);
                if (change.text) ytext.insert(change.rangeOffset, change.text);
              }
            }, this);
          } finally {
            this.syncing = false;
          }
        }),
      );
      FakeMonacoBinding.instances.push(this);
    }

    destroy(): void {
      this.ytext.unobserve(this.observer);
      for (const disposable of this.disposables) disposable.dispose();
      this.disposables = [];
      FakeMonacoBinding.instances = FakeMonacoBinding.instances.filter(
        (entry) => entry !== this,
      );
    }
  }

  class FakeProvider {
    static instances: FakeProvider[] = [];
    synced = false;
    destroyed = false;
    private handlers = new Map<string, Set<(arg: unknown) => void>>();

    constructor(
      readonly serverUrl: string,
      readonly roomname: string,
      readonly doc: Y.Doc,
      readonly options: {
        params: Record<string, string>;
        awareness: Awareness;
        disableBc: boolean;
      },
    ) {
      FakeProvider.instances.push(this);
    }

    get awareness(): Awareness {
      return this.options.awareness;
    }

    on(name: string, listener: (arg: unknown) => void): void {
      const set = this.handlers.get(name) ?? new Set();
      set.add(listener);
      this.handlers.set(name, set);
    }

    off(name: string, listener: (arg: unknown) => void): void {
      this.handlers.get(name)?.delete(listener);
    }

    emit(name: string, arg: unknown): void {
      for (const listener of [...(this.handlers.get(name) ?? [])]) listener(arg);
    }

    connect(): void {}
    disconnect(): void {}
    destroy(): void {
      this.destroyed = true;
      FakeProvider.instances = FakeProvider.instances.filter((e) => e !== this);
    }
  }

  return { FakeModel, FakeEditor, FakeMonacoBinding, FakeProvider };
});

vi.mock("y-websocket", () => ({ WebsocketProvider: harness.FakeProvider }));
vi.mock("y-monaco", () => ({ MonacoBinding: harness.FakeMonacoBinding }));

const DEFAULTS: UseCollabDocumentOptions = {
  projectId: "p1",
  documentId: "d1",
  enabled: true,
  readOnly: false,
  user: { name: "Me" },
};

let handle: ReturnType<typeof useCollabDocument>;
let participants: ReturnType<typeof useAwarenessParticipants>;
let model: InstanceType<typeof harness.FakeModel>;
let editor: InstanceType<typeof harness.FakeEditor>;
let view: ReturnType<typeof render>;
const fetchMock = vi.fn();

function Harness(props: UseCollabDocumentOptions) {
  handle = useCollabDocument(props);
  participants = useAwarenessParticipants(handle.awareness);
  return (
    <div>
      <span data-testid="status">{handle.status}</span>
      {participants.map((person) => (
        <span
          key={person.name}
          data-testid="participant"
          style={{ color: person.colour }}
        >
          {person.name}
        </span>
      ))}
    </div>
  );
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  harness.FakeProvider.instances = [];
  harness.FakeMonacoBinding.instances = [];
  model = new harness.FakeModel();
  editor = new harness.FakeEditor(model);
  setMonacoBindingTarget({ editor, model } as unknown as MonacoBindingTarget);
  view = render(<Harness {...DEFAULTS} />);
});

afterEach(() => {
  cleanup();
  setMonacoBindingTarget(null);
  vi.unstubAllGlobals();
});

function provider(): InstanceType<typeof harness.FakeProvider> {
  const instance = harness.FakeProvider.instances[0];
  if (!instance) throw new Error("no provider was created");
  return instance;
}

describe("useCollabDocument", () => {
  it("remote Y.Text change updates Monaco without scheduling a legacy save", () => {
    const p = provider();
    expect(p.serverUrl).toBe("ws://localhost:3000/api/realtime");
    expect(p.roomname).toBe("p1");
    expect(p.options.params.room).toBe("p1:d1");
    expect(p.options.disableBc).toBe(true);
    const binding = harness.FakeMonacoBinding.instances[0];
    expect(binding?.ytext).toBe(p.doc.getText(ROOM_TEXT_KEY));

    act(() => {
      p.doc.getText(ROOM_TEXT_KEY).insert(0, "hello from a peer");
    });

    expect(model.getValue()).toBe("hello from a peer");
    expect(handle.getText()).toBe("hello from a peer");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("applies AI hunks into Y.Text and never calls a save request", () => {
    const p = provider();
    act(() => {
      p.doc.getText(ROOM_TEXT_KEY).insert(0, "old line\nsecond\n");
    });
    const hunks = [
      {
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        lines: ["-old line", "+new line"],
      },
    ];

    act(() => handle.applyHunks(hunks));

    expect(handle.getText()).toBe("new line\nsecond\n");
    expect(model.getValue()).toBe("new line\nsecond\n");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("local Monaco edit creates a Yjs update", () => {
    const p = provider();
    const updates: unknown[] = [];
    p.doc.on("update", (update: unknown) => updates.push(update));

    act(() => {
      model.applyEdits([{ range: { startOffset: 0, endOffset: 0 }, text: "typed " }]);
    });

    expect(p.doc.getText(ROOM_TEXT_KEY).toString()).toBe("typed ");
    expect(updates.length).toBeGreaterThan(0);
  });

  it("viewer hook is read-only and rejects local writes", () => {
    cleanup();
    view = render(<Harness {...DEFAULTS} readOnly />);
    const p = provider();
    act(() => {
      p.doc.getText(ROOM_TEXT_KEY).insert(0, "peer text");
    });

    act(() => {
      handle.writeText("viewer wrote this");
      handle.applyHunks([
        {
          oldStart: 1,
          oldLines: 1,
          newStart: 1,
          newLines: 1,
          lines: ["-peer", "+viewer"],
        },
      ]);
      handle.loadText("viewer seeded this");
    });

    expect(handle.getText()).toBe("peer text");
    expect(model.getValue()).toBe("peer text");
  });

  it("seeds an empty room only before the first sync", () => {
    expect(provider()).toBeDefined();
    act(() => handle.loadText("initial content"));
    expect(handle.getText()).toBe("initial content");

    cleanup();
    view = render(<Harness {...DEFAULTS} />);
    const next = provider();
    next.synced = true;
    act(() => handle.loadText("stale content"));
    expect(handle.getText()).toBe("");
  });

  it("awareness publishes cursor line/column and renders participant name and colour", () => {
    const p = provider();
    editor.moveCursor(7, 3);
    expect(p.awareness.getLocalState()?.cursor).toEqual({ line: 7, column: 3 });
    // The hook's own identity is published for peers as well.
    expect(p.awareness.getLocalState()?.user).toMatchObject({ name: "Me" });

    const remote = new Awareness(new Y.Doc());
    remote.setLocalStateField("user", { name: "Ada", colour: "#ff0044" });
    act(() => {
      applyAwarenessUpdate(
        p.awareness,
        encodeAwarenessUpdate(remote, [remote.clientID]),
        "test",
      );
    });

    expect(participantsFromAwareness(p.awareness)).toContainEqual({
      name: "Ada",
      colour: "#ff0044",
    });
    const avatar = screen
      .getAllByTestId("participant")
      .find((element) => element.textContent === "Ada");
    expect(avatar).toBeDefined();
    expect(avatar?.style.color).toBe("rgb(255, 0, 68)");
    remote.destroy();
  });

  it("socket close sets status reconnecting then connected after resync", () => {
    const p = provider();
    expect(screen.getByTestId("status").textContent).toBe("reconnecting");

    // A socket opening is not a completed handshake: the server still has to
    // send its sync step, so the hook stays "reconnecting".
    act(() => p.emit("status", { status: "connected" }));
    expect(screen.getByTestId("status").textContent).toBe("reconnecting");

    act(() => {
      p.synced = true;
      p.emit("sync", true);
    });
    expect(screen.getByTestId("status").textContent).toBe("connected");

    // The 300 s function cutoff closes the socket.
    act(() => {
      p.synced = false;
      p.emit("sync", false);
      p.emit("status", { status: "disconnected" });
    });
    expect(screen.getByTestId("status").textContent).toBe("reconnecting");

    // The socket comes back and the server resyncs the Y.Text.
    act(() => {
      p.doc.getText(ROOM_TEXT_KEY).insert(0, "resynced");
      p.emit("status", { status: "connected" });
      p.synced = true;
      p.emit("sync", true);
    });
    expect(model.getValue()).toBe("resynced");
    expect(screen.getByTestId("status").textContent).toBe("connected");

    act(() => p.emit("closed", { code: 4403, reason: "access revoked" }));
    expect(screen.getByTestId("status").textContent).toBe("offline");
  });

  it("reports a terminal role-downgrade close so the shell can refresh the RSC", () => {
    const onClose = vi.fn();
    cleanup();
    view = render(<Harness {...DEFAULTS} onClose={onClose} />);
    const p = provider();

    // y-websocket emits `closed` with [closeEvent, provider]; the fake above
    // passes the same shape so the hook sees the real wire close code.
    act(() => p.emit("closed", [{ code: 4404, reason: "role downgraded" }, p]));
    expect(onClose).toHaveBeenCalledWith({ code: 4404, reason: "role downgraded" });
    expect(screen.getByTestId("status").textContent).toBe("offline");
  });

  it("applies hunks as targeted Y.Text edits so a peer edit between read and apply survives", () => {
    const p = provider();
    const ytext = p.doc.getText(ROOM_TEXT_KEY);
    act(() => ytext.insert(0, "old line\nsecond\n"));
    // The hunks are computed from this snapshot; a peer then appends a line
    // before the hook applies them.
    const hunks = [
      {
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        lines: ["-old line", "+new line"],
      },
    ];
    act(() => ytext.insert(ytext.length, "peer appended\n"));

    act(() => handle.applyHunks(hunks));

    expect(handle.getText()).toBe("new line\nsecond\npeer appended\n");
    expect(model.getValue()).toBe("new line\nsecond\npeer appended\n");
  });

  it("applies multiple hunks and insertions without disturbing untouched lines", () => {
    const p = provider();
    act(() => p.doc.getText(ROOM_TEXT_KEY).insert(0, "a\nb\nc\n"));

    act(() =>
      handle.applyHunks([
        {
          oldStart: 1,
          oldLines: 1,
          newStart: 1,
          newLines: 1,
          lines: ["-a", "+A"],
        },
        {
          oldStart: 2,
          oldLines: 0,
          newStart: 2,
          newLines: 1,
          lines: ["+inserted"],
        },
      ]),
    );

    expect(handle.getText()).toBe("A\ninserted\nb\nc\n");
    expect(model.getValue()).toBe("A\ninserted\nb\nc\n");
  });

  it("rejects hunks whose target changed instead of overwriting a peer edit", () => {
    const p = provider();
    const ytext = p.doc.getText(ROOM_TEXT_KEY);
    act(() => ytext.insert(0, "old line\nsecond\n"));
    const hunks = [
      {
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        lines: ["-old line", "+new line"],
      },
    ];
    act(() => {
      ytext.delete(0, "old line".length);
      ytext.insert(0, "peer rewrote line");
    });

    expect(() => handle.applyHunks(hunks)).toThrow(/does not match/);
    expect(handle.getText()).toBe("peer rewrote line\nsecond\n");
  });

  it("rebinds when the active Monaco model changes and cleans up on unmount", () => {
    const p = provider();
    const first = harness.FakeMonacoBinding.instances[0];
    const nextModel = new harness.FakeModel();
    const nextEditor = new harness.FakeEditor(nextModel);
    act(() => {
      setMonacoBindingTarget({
        editor: nextEditor,
        model: nextModel,
      } as unknown as MonacoBindingTarget);
    });
    expect(first).toBeDefined();
    expect(harness.FakeMonacoBinding.instances).not.toContain(first);
    expect(harness.FakeMonacoBinding.instances).toHaveLength(1);
    expect(harness.FakeMonacoBinding.instances[0]?.model).toBe(nextModel);

    act(() => {
      p.doc.getText(ROOM_TEXT_KEY).insert(0, "in the new tab");
    });
    expect(nextModel.getValue()).toBe("in the new tab");

    view.unmount();
    expect(p.destroyed).toBe(true);
    expect(harness.FakeMonacoBinding.instances).toHaveLength(0);
  });

  it("disables the room when the hook is not enabled", () => {
    cleanup();
    view = render(<Harness {...DEFAULTS} enabled={false} />);
    expect(harness.FakeProvider.instances).toHaveLength(0);
    expect(screen.getByTestId("status").textContent).toBe("offline");
    expect(handle.getText()).toBe("");
  });
});
