// @vitest-environment jsdom
import { forwardRef, useEffect, useImperativeHandle, useState, type ForwardedRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PREFERENCES } from "@spektrum/shared/preferences";
import { PreferencesProvider } from "@/components/preferences-provider";
import * as Y from "yjs";
import { ROOM_TEXT_KEY } from "@/lib/collab-room";

// The client shell refreshes the RSC tree after a mutation; jsdom has no app
// router, so stub the one hook it uses with a shared spy we can assert on.
const router = vi.hoisted(() => ({ refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
}));

// jsdom cannot load Monaco; the dynamic import would otherwise pull the real
// module into the test.
const state = vi.hoisted(() => ({
  selectionHandler: null as null | ((range: unknown) => void),
  changeHandler: null as null | ((value: string) => void),
  cursorPositionHandler: null as null | ((position: { lineNumber: number; column: number }) => void),
  monacoProps: null as Record<string, unknown> | null,
  revealRange: vi.fn(),
  revealRanges: vi.fn(),
  focus: vi.fn(),
  composerProps: null as Record<string, unknown> | null,
  flush: vi.fn(async () => undefined),
  schedule: vi.fn(),
  autosaveOptions: null as Record<string, unknown> | null,
  pdfViewerProps: null as Record<string, unknown> | null,
  acceptResult: null as unknown,
  loadValue: vi.fn(),
  /** Stand-in for the Monaco content widget's DOM node used by the menu. */
  inlineAnchor: null as HTMLDivElement | null,
  /** The Y.Text the fake binding observes; edits here stand in for peers. */
  ytext: null as Y.Text | null,
}));

// The realtime hook is mocked at the module boundary: the shell only decides
// which persistence path to use and how to route hunk acceptance.
const collab = vi.hoisted(() => ({
  options: null as Record<string, unknown> | null,
  awareness: null as unknown,
  status: "connected",
  participants: [] as Array<{ name: string; colour: string }>,
  getText: vi.fn(() => state.ytext?.toString() ?? ""),
  loadText: vi.fn(),
  writeText: vi.fn(),
  applyHunks: vi.fn(),
}));

const chat = vi.hoisted(() => ({
  parts: [] as unknown[],
  setDiffStatus: vi.fn(),
  send: vi.fn(),
  reset: vi.fn(),
  loadThread: vi.fn(async () => undefined),
  stop: vi.fn(),
  rerun: vi.fn(),
}));

// The SyncTeX map is fetched over HTTP; feed a controlled map into the shell so
// PDF text selection can be resolved to source lines without a render server.
const synctex = vi.hoisted(() => ({ map: null as import("@spektrum/shared/compile").SyncTexMap | null }));
vi.mock("@/lib/synctex-client", () => ({
  fetchSyncTex: vi.fn(async () => synctex.map),
}));

// The editor now drives local compilation through a hook; keep its state
// controllable so the tests can push queued/result events into the shell.
const compile = vi.hoisted(() => ({
  status: null as null | Record<string, unknown>,
  emit: null as null | ((event: null | Record<string, unknown>) => void),
  start: vi.fn(async (_mainFile: string) => undefined),
}));

// Monaco is loaded through next/dynamic, so the mock has to sit there.
vi.mock("next/dynamic", () => ({
  default: () =>
    forwardRef((props: Record<string, unknown>, ref: ForwardedRef<unknown>) => {
      // The shell dynamically imports both Monaco and the PDF viewer. The
      // viewer is the one that receives a pdfUrl.
      if ("pdfUrl" in props) {
        state.pdfViewerProps = props;
        return <div data-testid="pdf-viewer" />;
      }
      // A stand-in for the Monaco content widget's DOM node: the portal that
      // renders InlineAiMenu needs a real node attached to the document.
      useEffect(() => {
        const node = document.createElement("div");
        node.setAttribute("data-testid", "inline-ai-anchor");
        document.body.appendChild(node);
        state.inlineAnchor = node;
        (props.onInlineMenuAnchor as ((node: HTMLElement | null) => void) | undefined)?.(node);
        return () => {
          node.remove();
          state.inlineAnchor = null;
        };
      }, []);
      state.selectionHandler = (range: unknown) => {
        (props.onSelectionChange as (range: unknown) => void)?.(range);
        // The real Monaco content widget re-anchors on every selection change.
        if (range && state.inlineAnchor) {
          (props.onInlineMenuAnchor as ((node: HTMLElement | null) => void) | undefined)?.(
            state.inlineAnchor,
          );
        }
      };
      state.changeHandler = props.onChange as (value: string) => void;
      state.cursorPositionHandler = props.onCursorPosition as
        | ((position: { lineNumber: number; column: number }) => void)
        | undefined ?? null;
      state.monacoProps = props;
      useImperativeHandle(ref, () => ({
        revealRange: state.revealRange,
        revealRanges: state.revealRanges,
        focus: state.focus,
        getValue: () => String(state.monacoProps?.value ?? ""),
        loadValue: state.loadValue,
        applyHunks: vi.fn(),
      }));
      return <div data-testid="monaco-editor" />;
    }),
}));

vi.mock("./composer/composer", () => ({
  Composer: (props: Record<string, unknown>) => {
    state.composerProps = props;
    return <div data-testid="composer-mock" />;
  },
}));

vi.mock("./use-autosave", () => ({
  useAutosave: (options: Record<string, unknown>) => {
    state.autosaveOptions = options;
    return {
      schedule: state.schedule,
      flush: state.flush,
      isDirty: () => false,
    };
  },
}));

vi.mock("@/lib/use-collab-document", () => ({
  useCollabDocument: (options: Record<string, unknown>) => {
    collab.options = options;
    return {
      getText: collab.getText,
      loadText: collab.loadText,
      writeText: collab.writeText,
      applyHunks: collab.applyHunks,
      awareness: collab.awareness,
      status: collab.status,
    };
  },
  useAwarenessParticipants: () => collab.participants,
}));

vi.mock("./composer/use-chat", () => ({
  useChat: () => ({
    parts: chat.parts,
    status: "idle",
    threadId: "t1",
    setDiffStatus: chat.setDiffStatus,
    send: chat.send,
    reset: chat.reset,
    loadThread: chat.loadThread,
    stop: chat.stop,
    rerun: chat.rerun,
  }),
}));

vi.mock("./composer/diff-widget", () => ({
  DiffWidget: (props: {
    part: { id: string };
    onAccept: (part: unknown) => Promise<unknown>;
  }) => (
    <button
      type="button"
      onClick={() => {
        void props.onAccept(props.part).then((result) => {
          state.acceptResult = result;
        });
      }}
    >
      Accept diff
    </button>
  ),
}));

vi.mock("@/lib/render-client", () => ({
  useLocalCompile: () => {
    const [status, setStatus] = useState(compile.status);
    compile.emit = setStatus;
    return { status, start: compile.start };
  },
}));

import { EditorClient } from "./editor-client";
import type { DocumentRecord } from "@/lib/documents";
import {
  createLocalPdfUrl,
  getLocalPdfBytes,
} from "@/lib/compile-client";
import {
  EDIT_SELECTION_PROMPT,
  PROOFREAD_PROMPT,
} from "@/editor/inline-ai-menu";
import { DUPLICATE_PATH_MESSAGE } from "@/lib/document-client";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

let fetchStub: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  collab.options = null;
  collab.participants = [];
  router.refresh.mockClear();
  collab.applyHunks.mockClear();
  collab.writeText.mockClear();
  chat.parts = [];
  chat.setDiffStatus.mockClear();
  state.acceptResult = null;
  state.loadValue.mockClear();
  // A real Y.Text stands in for the room document. Its observer is the fake
  // binding's remote → Monaco path: a peer edit lands in Y.Text, which pushes
  // the merged text through Monaco's onChange exactly as MonacoBinding does.
  state.ytext = new Y.Doc().getText(ROOM_TEXT_KEY);
  state.ytext.observe(() => {
    state.changeHandler?.(state.ytext?.toString() ?? "");
  });
  // Tabs are written to the URL by the shell; jsdom keeps the URL between
  // tests, so a stale ?p= would open another tab on the next render.
  window.history.replaceState(null, "", "/");
  fetchStub = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchStub);
});

// Full records: EditorClient now receives blobKey/content so it can decide
// room eligibility without relying on DocumentSummary.kind.
const DOCS: DocumentRecord[] = [
  {
    id: "d1",
    path: "main.tex",
    kind: "tex",
    updatedAt: "2026-11-12T10:00:00.000Z",
    content: "\\documentclass{article}",
    blobKey: null,
  },
];

const DOC: DocumentRecord = DOCS[0]!;

type ShellProps = Partial<React.ComponentProps<typeof EditorClient>>;

function editorTree(overrides: ShellProps = {}) {
  return (
    <PreferencesProvider initial={DEFAULT_PREFERENCES}>
      <EditorClient
        project={{ id: "p1", name: "My Project" }}
        projects={[
          { id: "p1", name: "My Project" },
          { id: "p2", name: "Other Project" },
        ]}
        documents={DOCS}
        initialDocument={DOC}
        user={{ name: "Keylhan Paumard", email: "owner@spektrum.local" }}
        aiEnabled
        collabEnabled={false}
        role="owner"
        readOnly={false}
        {...overrides}
      />
    </PreferencesProvider>
  );
}

function renderShell(overrides: ShellProps = {}) {
  return render(editorTree(overrides));
}

function collabMode(): string | null {
  return screen.getByTestId("editor-area-placeholder").getAttribute("data-mode");
}

/** A peer writes into Y.Text; the fake binding forwards it to Monaco. */
function remoteYTextEdit(text: string): void {
  const ytext = state.ytext;
  if (!ytext) throw new Error("no fake Y.Text");
  act(() => ytext.insert(ytext.length, text));
}

describe("EditorClient selection wiring", () => {
  beforeEach(() => {
    state.selectionHandler = null;
    state.revealRange.mockClear();
    state.flush.mockClear();
    state.composerProps = null;
  });

  it("passes Monaco selections to the composer with the active path", () => {
    renderShell();
    act(() => state.selectionHandler!({ startLine: 55, endLine: 112 }));
    expect(state.composerProps?.selection).toEqual({
      path: "main.tex",
      startLine: 55,
      endLine: 112,
    });
    act(() => state.selectionHandler!(null));
    expect(state.composerProps?.selection).toEqual({
      path: "main.tex",
      startLine: 55,
      endLine: 112,
    });
  });

  it("clears the selection and reveals a range through the composer callbacks", () => {
    renderShell();
    act(() => state.selectionHandler!({ startLine: 55, endLine: 112 }));
    const props = state.composerProps!;
    act(() => (props.onClearSelection as () => void)());
    expect(state.composerProps?.selection).toBeNull();
    const range = { path: "main.tex", startLine: 55, endLine: 112 };
    act(() => (props.onNavigateToSelection as (r: typeof range) => void)(range));
    expect(state.revealRange).toHaveBeenCalledWith(55, 112);
  });

  it("flushes autosave before the composer sends", async () => {
    renderShell();
    await (state.composerProps?.beforeSend as () => Promise<void>)();
    expect(state.flush).toHaveBeenCalledTimes(1);
  });
});

describe("EditorClient PDF text selection sync", () => {
  const rev = "b".repeat(64);
  const initialRender = {
    isCurrent: true,
    status: "ok",
    revision: rev,
    pdfUrl: "blob:local-pdf",
    lastOkRevision: rev,
    mainFile: "main.tex",
    durationMs: 12,
    diagnostics: [],
    stats: null,
  };
  const docs: DocumentRecord[] = [
    {
      id: "d1",
      path: "main.tex",
      kind: "tex",
      updatedAt: "2026-11-12T10:00:00.000Z",
      content: "first line\nsecond line\nHello world\nfourth line",
      blobKey: null,
    },
  ];

  beforeEach(() => {
    synctex.map = null;
    state.revealRange.mockClear();
    state.revealRanges.mockClear();
    state.pdfViewerProps = null;
  });

  function select(
    page: number,
    text: string,
    geometry?: { y: number; height?: number },
  ): void {
    const handler = state.pdfViewerProps?.onTextSelect as
      | ((page: number, text: string, geometry?: { y: number; height?: number }) => void)
      | undefined;
    if (!handler) throw new Error("no onTextSelect handler on the PDF viewer");
    act(() => handler(page, text, geometry));
  }

  it("looks up the selection after a debounce and reveals the mapped line", async () => {
    synctex.map = {
      forward: {},
      backward: [
        {
          page: 1,
          anchors: [{ y: 0.4, path: "main.tex", line: 3 }],
        },
      ],
    };
    renderShell({
      documents: docs,
      initialDocument: docs[0]!,
      initialRender,
    });
    await screen.findByTestId("pdf-viewer");
    // Let the async fetch of the SyncTeX map settle before selecting.
    await act(async () => {});

    select(1, "Hello world");
    expect(state.revealRanges).not.toHaveBeenCalled();

    // The final selection must contain the mapped line, not just a call count.
    await waitFor(() =>
      expect(state.revealRanges).toHaveBeenCalledWith([
        { startLine: 3, endLine: 4 },
      ]),
    );
  });

  it("does nothing when there is no SyncTeX map", async () => {
    renderShell({
      documents: docs,
      initialDocument: docs[0]!,
      initialRender,
    });
    await screen.findByTestId("pdf-viewer");
    await act(async () => {});
    select(1, "Hello world");
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(state.revealRanges).not.toHaveBeenCalled();
  });

  it("does nothing when the selected text matches no anchor", async () => {
    synctex.map = {
      forward: {},
      backward: [
        {
          page: 1,
          anchors: [{ y: 0.4, path: "main.tex", line: 3 }],
        },
      ],
    };
    renderShell({
      documents: docs,
      initialDocument: docs[0]!,
      initialRender,
    });
    await screen.findByTestId("pdf-viewer");
    await act(async () => {});
    select(1, "unrelated prose");
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(state.revealRanges).not.toHaveBeenCalled();
  });

  it("reveals every mapped line of a multi-line selection", async () => {
    synctex.map = {
      forward: {},
      backward: [
        {
          page: 1,
          anchors: [
            { y: 0.2, path: "main.tex", line: 1 },
            { y: 0.4, path: "main.tex", line: 3 },
          ],
        },
      ],
    };
    renderShell({
      documents: docs,
      initialDocument: docs[0]!,
      initialRender,
    });
    await screen.findByTestId("pdf-viewer");
    await act(async () => {});
    select(1, "first line Hello world");
    // Both ranges must survive in ONE final setSelections call; revealing
    // them one at a time used to leave only the last line highlighted.
    await waitFor(() =>
      expect(state.revealRanges).toHaveBeenCalledWith([
        { startLine: 1, endLine: 2 },
        { startLine: 3, endLine: 4 },
      ]),
    );
  });

  it("resolves the selection by geometry even when the rendered text does not match", async () => {
    synctex.map = {
      forward: {},
      backward: [
        {
          page: 1,
          anchors: [{ y: 0.4, path: "main.tex", line: 3 }],
        },
      ],
    };
    renderShell({
      documents: docs,
      initialDocument: docs[0]!,
      initialRender,
    });
    await screen.findByTestId("pdf-viewer");
    await act(async () => {});
    select(1, "unrelated prose", { y: 0.4, height: 0.01 });
    await waitFor(() =>
      expect(state.revealRanges).toHaveBeenCalledWith([
        { startLine: 3, endLine: 4 },
      ]),
    );
  });
});

describe("EditorClient", () => {
  it("renders the three-column shell with the sidebar, tabs and placeholders", async () => {
    renderShell();
    expect(screen.getByTestId("editor-root")).toBeTruthy();
    expect(screen.getByTestId("project-sidebar")).toBeTruthy();
    expect(screen.getByText("My Project")).toBeTruthy();
    expect(screen.getByText("Files")).toBeTruthy();
    expect(screen.getByText("Chats")).toBeTruthy();
    expect(screen.getByTestId("tab-main.tex").textContent).toContain("main.tex");
    expect(screen.queryByTestId("editor-icon-strip")).toBeNull();
    // Right pane's captured pre-compile state.
    expect(screen.getByTestId("pdf-pane")).toBeTruthy();
    expect(screen.getAllByText("Initializing...").length).toBeGreaterThanOrEqual(1);
    // The dynamic Monaco import resolves asynchronously in tests.
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    expect(screen.getByTestId("composer-slot-placeholder")).toBeTruthy();
  });

  it("opens an uploaded PDF in the viewer instead of an empty code editor", async () => {
    const pdf: DocumentRecord = {
      id: "d2",
      path: "paper.pdf",
      kind: "img",
      updatedAt: "2026-11-12T10:00:00.000Z",
      content: null,
      blobKey: "p1/paper.pdf",
    };
    renderShell({ documents: [...DOCS, pdf] });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();

    await userEvent.click(screen.getByText("paper.pdf"));

    expect(await screen.findByTestId("pdf-viewer")).toBeTruthy();
    expect(screen.queryByTestId("monaco-editor")).toBeNull();
  });

  it("resizes the chat panel by dragging its top handle", () => {
    renderShell();
    const slot = screen.getByTestId("composer-slot-placeholder");
    expect(slot.style.height).toBe("260px");

    const handle = screen.getByRole("separator", { name: "Resize chat" });
    expect(handle.className).toContain("w-10");
    expect(handle.className).toContain("rounded-full");
    fireEvent.pointerDown(handle, { clientY: 200, pointerId: 1 });
    fireEvent.pointerMove(window, { clientY: 140, pointerId: 1 });
    fireEvent.pointerUp(window, { clientY: 140, pointerId: 1 });

    expect(slot.style.height).toBe("320px");
  });

  it("shows the Prism-style chat header controls", () => {
    renderShell();
    const newChat = screen.getByRole("button", { name: "New chat" });
    expect(newChat.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 16 16");
    expect(screen.getByRole("button", { name: "Close chat" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pop out chat" })).toBeTruthy();
    expect(screen.getByTestId("chat-panel").className).toContain("bg-bg-sidepanel/85");
    expect(screen.getByTestId("chat-panel").className).toContain("backdrop-blur-xl");
    expect(screen.getByTestId("chat-panel").className).toContain("backdrop-brightness-50");
    expect(
      screen.getByRole("button", { name: "New chat" }).parentElement?.className,
    ).toContain("mt-1");
    const slot = screen.getByTestId("composer-slot-placeholder");
    expect(slot.className).toContain("absolute");
    expect(slot.parentElement?.className).toContain("relative");
    const handle = screen.getByRole("separator", { name: "Resize chat" });
    expect(handle.className).toContain("absolute");
    expect(handle.className).toContain("top-1");
  });

  it("closes the chat and reopens it from the tab strip", async () => {
    renderShell();
    expect(screen.getByTestId("chat-panel")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Close chat" }));
    expect(screen.queryByTestId("chat-panel")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Open chat" }));
    expect(screen.getByTestId("chat-panel")).toBeTruthy();
  });

  it("pops the chat out into the right column and docks it back", async () => {
    renderShell();
    expect(screen.getByTestId("chat-panel")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Pop out chat" }));

    expect(screen.queryByTestId("chat-panel")).toBeNull();
    expect(screen.getByTestId("chat-panel-popped")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New chat" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Dock chat" }).querySelector("svg")?.classList.contains("rotate-180"),
    ).toBe(true);

    await userEvent.click(screen.getByRole("button", { name: "Dock chat" }));

    expect(screen.getByTestId("chat-panel")).toBeTruthy();
    expect(screen.queryByTestId("chat-panel-popped")).toBeNull();
  });

  it("starts a fresh local compile from the PDF refresh button", async () => {
    renderShell({
      mainFilePath: "main.tex",
      initialRender: {
        isCurrent: true,
        status: "ok",
        revision: "a".repeat(64),
        pdfUrl: "/render.pdf",
        lastOkRevision: "a".repeat(64),
        mainFile: "main.tex",
        durationMs: 10,
        diagnostics: [],
        stats: null,
      },
    });
    compile.start.mockClear();

    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));

    expect(compile.start).toHaveBeenCalledWith("main.tex");
  });

  it("keeps the PDF sheet square under a compile error banner", () => {
    renderShell({
      initialRender: {
        isCurrent: false,
        status: "error",
        revision: "a".repeat(64),
        pdfUrl: "/render.pdf",
        lastOkRevision: null,
        mainFile: "main.tex",
        durationMs: 0,
        diagnostics: [{ severity: "error", message: "boom", raw: "boom" }],
        stats: null,
      },
    });
    expect(screen.getByTestId("compile-error")).toBeTruthy();
    expect(screen.getByTestId("pdf-preview-sheet").className).toContain("rounded-t-none");
  });

  it("renders without crashing and with no tab when there are no documents", () => {
    renderShell({ documents: [], initialDocument: null });
    expect(screen.getByTestId("editor-root")).toBeTruthy();
    expect(screen.queryByTestId("tab-main.tex")).toBeNull();
    expect(screen.getByTestId("pdf-pane")).toBeTruthy();
  });

  it("starts a local compile after Ctrl+S flushes the buffer", async () => {
    renderShell({
      mainFilePath: "main.tex",
      initialRender: {
        isCurrent: true,
        status: "ok",
        revision: "a".repeat(64),
        pdfUrl: "/render.pdf",
        lastOkRevision: "a".repeat(64),
        mainFile: "main.tex",
        durationMs: 10,
        diagnostics: [],
        stats: null,
      },
    });
    compile.start.mockClear();
    state.flush.mockClear();

    fireEvent.keyDown(window, { key: "s", ctrlKey: true });

    await waitFor(() => expect(state.flush).toHaveBeenCalled());
    await waitFor(() => expect(compile.start).toHaveBeenCalledWith("main.tex"));
  });

  it("shows the PDF from a local result event", async () => {
    state.pdfViewerProps = null;
    renderShell({ mainFilePath: "main.tex", initialRender: null });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();

    act(() => {
      compile.emit?.({
        event: "result",
        revision: "a".repeat(64),
        pdfUrl: "blob:local-pdf",
        diagnostics: [],
        stats: null,
        durationMs: 12,
      });
    });

    expect(await screen.findByTestId("pdf-viewer")).toBeTruthy();
    expect(
      (state.pdfViewerProps as Record<string, unknown> | null)?.pdfUrl,
    ).toBe("blob:local-pdf");
    expect(screen.getByTestId("pdf-pill").getAttribute("aria-label")).toBe("Compiled");
  });

  it("does not carry the previous project's local PDF across a project switch", async () => {
    if (typeof URL.createObjectURL !== "function") {
      Object.defineProperty(URL, "createObjectURL", {
        value: vi.fn(() => "blob:old-project-pdf"),
        configurable: true,
        writable: true,
      });
      Object.defineProperty(URL, "revokeObjectURL", {
        value: vi.fn(),
        configurable: true,
        writable: true,
      });
    }
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:old-project-pdf");
    const revision = "a".repeat(64);
    createLocalPdfUrl("p1", revision, new Uint8Array([37, 80, 68, 70]));

    const { rerender } = renderShell({
      mainFilePath: "main.tex",
      initialRender: {
        isCurrent: true,
        status: "ok",
        revision,
        pdfUrl: "/first-project.pdf",
        lastOkRevision: revision,
        mainFile: "main.tex",
        durationMs: 5,
        diagnostics: [],
        stats: null,
      },
    });
    act(() => {
      compile.emit?.({
        event: "result",
        revision,
        pdfUrl: "blob:old-project-pdf",
        diagnostics: [],
        stats: null,
        durationMs: 5,
      });
    });
    expect(
      screen.getByRole("link", { name: "Download" }).getAttribute("href"),
    ).toBe("blob:old-project-pdf");

    rerender(
      editorTree({
        project: { id: "p2", name: "Other Project" },
        mainFilePath: "main.tex",
        initialRender: {
          isCurrent: true,
          status: "ok",
          revision: "c".repeat(64),
          pdfUrl: "/other-project.pdf",
          lastOkRevision: "c".repeat(64),
          mainFile: "main.tex",
          durationMs: 5,
          diagnostics: [],
          stats: null,
        },
      }),
    );

    await waitFor(() =>
      expect(
        screen.getByRole("link", { name: "Download" }).getAttribute("href"),
      ).toBe("/other-project.pdf"),
    );
    expect(getLocalPdfBytes("p1", revision)).toBeNull();
  });
});

describe("EditorClient share wiring", () => {
  it("opens the Share dialog from the sidebar Invite button", async () => {
    renderShell({ canInvite: true });
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    expect(
      screen.getByRole("dialog", { name: 'Share "My Project"' }),
    ).toBeTruthy();
  });
});

describe("EditorClient collaboration path selection", () => {
  beforeEach(() => {
    state.changeHandler = null;
    state.monacoProps = null;
    state.autosaveOptions = null;
    state.schedule.mockClear();
  });

  it("selects the collab path for an eligible full document when collabEnabled", () => {
    // DOC is a fresh inline .tex: blobKey null and kind tex.
    renderShell({ collabEnabled: true });
    expect(collabMode()).toBe("collab");
  });

  it("keeps the legacy path for an eligible document when collabEnabled is false", () => {
    renderShell({ collabEnabled: false });
    expect(collabMode()).toBe("legacy");
  });

  it("keeps the legacy path for a blob-backed .tex even when collabEnabled", async () => {
    const blobDoc: DocumentRecord = {
      ...DOC,
      content: null,
      blobKey: "p1/main.tex",
    };
    renderShell({
      collabEnabled: true,
      documents: [blobDoc],
      initialDocument: blobDoc,
    });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    expect(collabMode()).toBe("legacy");
  });

  it("keeps the legacy path for an image document even when collabEnabled", async () => {
    const image: DocumentRecord = {
      id: "d2",
      path: "paper.pdf",
      kind: "img",
      updatedAt: "2026-11-29T00:00:00.000Z",
      content: null,
      blobKey: "p1/paper.pdf",
    };
    renderShell({
      collabEnabled: true,
      documents: [...DOCS, image],
      initialDocument: image,
    });
    expect(await screen.findByTestId("pdf-viewer")).toBeTruthy();
    expect(collabMode()).toBe("legacy");
  });

  it("uses the full record of the active document, not DocumentSummary.kind alone", async () => {
    // The tab strip's summary says "tex"; the full active record is what
    // decides eligibility. Switching to a blob-backed .tex must select legacy.
    const blobDoc: DocumentRecord = {
      ...DOC,
      content: null,
      blobKey: "p1/main.tex",
    };
    renderShell({
      collabEnabled: true,
      documents: [blobDoc],
      initialDocument: blobDoc,
    });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    expect(collabMode()).toBe("legacy");
  });

  it("makes Monaco read-only for a viewer principal", async () => {
    renderShell({ role: "viewer", readOnly: true });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    expect(state.monacoProps?.readOnly).toBe(true);
  });

  it("mounts the hook and leaves Monaco editable for an editor in collab mode", async () => {
    renderShell({ collabEnabled: true, role: "editor", readOnly: false });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    expect(collabMode()).toBe("collab");
    expect(collab.options).toMatchObject({
      projectId: "p1",
      documentId: "d1",
      enabled: true,
      readOnly: false,
    });
    expect(state.monacoProps?.readOnly).toBe(false);
    expect(screen.queryByTestId("collab-pending-notice")).toBeNull();
    // The blanked autosave id is gone; the hook's `enabled` flag is the
    // explicit hand-off that keeps legacy PATCHes off the room.
    expect(state.autosaveOptions?.documentId).toBe("d1");
    expect(state.autosaveOptions?.enabled).toBe(false);
  });

  it("keeps a viewer read-only even inside a live room", async () => {
    renderShell({ collabEnabled: true, role: "viewer", readOnly: true });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    expect(collab.options).toMatchObject({ enabled: true, readOnly: true });
    expect(state.monacoProps?.readOnly).toBe(true);
  });

  it("refreshes the RSC and stays read-only after an editor-to-viewer downgrade", async () => {
    const view = render(editorTree({ collabEnabled: true, role: "editor", readOnly: false }));
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    expect(state.monacoProps?.readOnly).toBe(false);

    const onClose = collab.options?.onClose as (event: { code: number; reason: string }) => void;
    expect(onClose).toBeTypeOf("function");
    act(() => onClose({ code: 4404, reason: "role downgraded" }));

    // Until the refreshed RSC hands back the viewer role, the stale editor
    // props must not re-enable typing (the next keystroke would be a 4403).
    expect(router.refresh).toHaveBeenCalledTimes(1);
    expect(collab.options).toMatchObject({ readOnly: true });
    expect(state.monacoProps?.readOnly).toBe(true);

    view.rerender(editorTree({ collabEnabled: true, role: "viewer", readOnly: true }));
    expect(collab.options).toMatchObject({ readOnly: true });
    expect(state.monacoProps?.readOnly).toBe(true);
  });

  it("remote Y.Text change updates Monaco without scheduling a legacy save", async () => {
    collab.status = "connected";
    const doc = { ...DOC, content: "" };
    renderShell({ collabEnabled: true, documents: [doc], initialDocument: doc });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    remoteYTextEdit("a peer typed this");
    expect(state.schedule).not.toHaveBeenCalled();
    expect(state.monacoProps?.value).toBe("a peer typed this");
  });

  it("remote Y.Text change schedules compile like a local edit", async () => {
    renderShell({ collabEnabled: true, mainFilePath: "main.tex" });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    vi.useFakeTimers();
    compile.start.mockClear();

    remoteYTextEdit("remote remote");
    expect(compile.start).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(compile.start).toHaveBeenCalledTimes(1);

    // A local Monaco edit follows the same debounced path.
    act(() => state.changeHandler!("local local"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(compile.start).toHaveBeenCalledTimes(2);
  });

  it("collaborative AI hunk acceptance mutates Y.Text and never calls saveDocumentRequest", async () => {
    const hunk = {
      oldStart: 1,
      oldLines: 1,
      newStart: 1,
      newLines: 1,
      lines: ["-old line", "+new line"],
    };
    chat.parts = [
      {
        type: "diff",
        id: "part1",
        messageId: "m1",
        status: "pending",
        proposal: {
          path: "main.tex",
          kind: "replace",
          hunks: [hunk],
          originalHash: "unused",
          proposedContent: "new line\n",
          reason: "test",
        },
      },
    ];
    const collabDoc = { ...DOC, content: "old line\n" };
    renderShell({
      collabEnabled: true,
      documents: [collabDoc],
      initialDocument: collabDoc,
    });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Accept diff" }));

    expect(collab.applyHunks).toHaveBeenCalledWith([hunk]);
    const documentPatches = fetchStub.mock.calls.filter(
      ([url, init]) =>
        String(url).includes("/documents/d1") &&
        (init as RequestInit | undefined)?.method === "PATCH",
    );
    expect(documentPatches).toHaveLength(0);
  });

  it("feeds live awareness participants into the sidebar and Share dialog", async () => {
    collab.participants = [{ name: "Ada", colour: "#ff0044" }];
    renderShell({ collabEnabled: true, canInvite: true });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    expect(screen.getAllByTestId("presence-avatar")[0]?.getAttribute("aria-label")).toBe(
      "Ada",
    );
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    const dialog = screen.getByRole("dialog", { name: 'Share "My Project"' });
    expect(dialog.querySelectorAll('[data-testid="presence-avatar"]')).toHaveLength(1);
  });

  it("never pushes fetched DB content into Monaco while loading a room document", async () => {
    const notes: DocumentRecord = {
      id: "d2",
      path: "notes.tex",
      kind: "tex",
      updatedAt: "2026-11-29T00:00:00.000Z",
      content: "stale DB text",
      blobKey: null,
    };
    fetchStub.mockImplementation(
      async () =>
        new Response(JSON.stringify({ document: notes }), { status: 200 }),
    );
    renderShell({ collabEnabled: true, documents: [DOC, notes] });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();

    await userEvent.click(screen.getByText("notes.tex"));
    await waitFor(() => expect(state.monacoProps?.path).toBe("notes.tex"));
    // Wait until the GET's .then has actually run (the baseline advances there).

    await waitFor(() =>
      expect(
        (state.autosaveOptions?.getBaseline as () => string)(),
      ).toBe(notes.updatedAt),
    );
    // The binding, not the GET, supplies the text. loadValue would make the
    // DB a second writer and could clobber a peer edit that arrived mid-GET.
    expect(state.loadValue).not.toHaveBeenCalled();
    expect(collab.options?.documentId).toBe("d2");
  });

  it("never pushes conflict-reload DB content into Monaco inside a room", async () => {
    const conflicted: DocumentRecord = {
      ...DOC,
      content: "stale DB conflict text",
      updatedAt: "2026-11-29T01:00:00.000Z",
    };
    fetchStub.mockImplementation(
      async () =>
        new Response(JSON.stringify({ document: conflicted }), { status: 200 }),
    );
    renderShell({ collabEnabled: true });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();

    act(() => {
      compile.emit?.({
        event: "conflict",
        documentId: "d1",
        revision: "r1",
      });
    });
    await waitFor(() =>
      expect(
        (state.autosaveOptions?.getBaseline as () => string)(),
      ).toBe(conflicted.updatedAt),
    );
    expect(state.loadValue).not.toHaveBeenCalled();
    expect(state.monacoProps?.value).toBe(DOC.content);
  });

  it("rejects non-active-document hunks in a collab project instead of saving them", async () => {
    const notes: DocumentRecord = {
      id: "d2",
      path: "notes.tex",
      kind: "tex",
      updatedAt: "2026-11-29T00:00:00.000Z",
      content: "old line\n",
      blobKey: null,
    };
    chat.parts = [
      {
        type: "diff",
        id: "part2",
        messageId: "m2",
        status: "pending",
        proposal: {
          path: "notes.tex",
          kind: "replace",
          hunks: [
            {
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              lines: ["-old line", "+new line"],
            },
          ],
          originalHash: "unused",
          proposedContent: "new line\n",
          reason: "test",
        },
      },
    ];
    renderShell({ collabEnabled: true, documents: [DOC, notes] });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Accept diff" }));

    expect(state.acceptResult).toMatchObject({ ok: false });
    expect(String((state.acceptResult as { error?: string }).error)).toMatch(
      /open the file first/i,
    );
    expect(collab.applyHunks).not.toHaveBeenCalled();
    const documentPatches = fetchStub.mock.calls.filter(
      ([url, init]) =>
        String(url).includes("/documents/") &&
        (init as RequestInit | undefined)?.method === "PATCH",
    );
    expect(documentPatches).toHaveLength(0);
  });

  it("keeps solo-project autosave editable and unsaved edits scheduled", async () => {
    renderShell({ collabEnabled: false, role: "owner", readOnly: false });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    expect(collabMode()).toBe("legacy");
    expect(state.monacoProps?.readOnly).toBe(false);
    expect(screen.queryByTestId("collab-pending-notice")).toBeNull();
    expect(state.autosaveOptions?.documentId).toBe("d1");

    act(() => state.changeHandler!("edited in a solo project"));
    expect(state.schedule).toHaveBeenCalledTimes(1);
  });
});
describe("EditorClient inline AI wiring", () => {
  const comment = {
    id: "c1",
    projectId: "p1",
    userId: "u1",
    path: "main.tex",
    startLine: 1,
    endLine: 1,
    quote: DOC.content,
    body: "Tighten this paragraph.",
    resolvedAt: null,
    createdAt: "2026-11-29T00:00:00.000Z",
  };

  beforeEach(() => {
    state.selectionHandler = null;
    state.composerProps = null;
    state.focus.mockClear();
    chat.send.mockClear();
    chat.reset.mockClear();
    fetchStub.mockImplementation(async () => new Response("{}", { status: 200 }));
  });

  function selectLines(startLine: number, endLine: number): void {
    act(() => state.selectionHandler!({ startLine, endLine }));
  }

  function pressCtrlK(): void {
    // Monaco's standalone keybinding service stops propagation of the Ctrl+K
    // chord prefix on the editor container before a bubble-phase window
    // listener can see it. Reproduce that with a listener on body.
    const stop = (event: KeyboardEvent) => event.stopPropagation();
    document.body.addEventListener("keydown", stop);
    try {
      fireEvent.keyDown(screen.getByTestId("monaco-editor"), {
        key: "k",
        ctrlKey: true,
        bubbles: true,
      });
    } finally {
      document.body.removeEventListener("keydown", stop);
    }
  }

  it("Ctrl+K opens the inline menu with a prompt row when the caret is collapsed", async () => {
    renderShell();
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();

    pressCtrlK();

    expect(screen.getByTestId("inline-ai-menu")).toBeTruthy();
    expect(state.monacoProps?.showEmptyLineHint).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId("inline-ai-prompt"));
    // The existing thread must survive: Ctrl+K is not "New chat".
    expect(chat.reset).not.toHaveBeenCalled();
    expect(chat.send).not.toHaveBeenCalled();
  });

  it("Ctrl+K does not open the chat panel", async () => {
    renderShell();
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Close chat" }));
    expect(screen.queryByTestId("chat-panel")).toBeNull();

    pressCtrlK();

    expect(screen.getByTestId("inline-ai-menu")).toBeTruthy();
    expect(screen.queryByTestId("chat-panel")).toBeNull();
  });

  it("empty-line hint is disabled without AI", async () => {
    renderShell({ aiEnabled: false });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    expect(state.monacoProps?.showEmptyLineHint).toBe(false);
  });

  it("inline menu no longer renders the hint", async () => {
    renderShell();
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    pressCtrlK();
    expect(screen.getByTestId("inline-ai-menu")).toBeTruthy();
    expect(screen.queryByTestId("inline-ai-hint")).toBeNull();
  });

  it("inline prompt with no selection pins the whole active file", async () => {
    renderShell();
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();

    pressCtrlK();
    const input = screen.getByTestId("inline-ai-prompt");
    fireEvent.change(input, { target: { value: "rewrite this line" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(chat.send).toHaveBeenCalledWith(
      "rewrite this line",
      "Medium",
      ["main.tex"],
      "rewrite this line",
      undefined,
    );
    expect(screen.queryByTestId("inline-ai-menu")).toBeNull();
  });

  it("inline prompt with a selection pins the path and range", async () => {
    renderShell();
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    selectLines(4, 9);

    pressCtrlK();
    const input = screen.getByTestId("inline-ai-prompt");
    fireEvent.change(input, { target: { value: "shorten" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(chat.send).toHaveBeenCalledTimes(1);
    expect(chat.send.mock.calls[0]?.[4]).toMatchObject({
      path: "main.tex",
      startLine: 4,
      endLine: 9,
    });
  });

  it("collapsing a selection clears the inline pin but keeps the composer chip", async () => {
    renderShell();
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    selectLines(4, 9);
    // A caret click clears Monaco's live selection; the composer chip stays.
    act(() => state.selectionHandler!(null));
    expect(state.composerProps?.selection).toMatchObject({
      path: "main.tex",
      startLine: 4,
      endLine: 9,
    });

    pressCtrlK();
    expect(screen.queryByTestId("inline-ai-hint")).toBeNull();
    const input = screen.getByTestId("inline-ai-prompt");
    fireEvent.change(input, { target: { value: "rewrite this line" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(chat.send).toHaveBeenCalledTimes(1);
    expect(chat.send.mock.calls[0]?.[4]).toBeUndefined();
  });

  it("repeated Ctrl+K focuses and selects the inline prompt", async () => {
    renderShell();
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();

    pressCtrlK();
    const input = screen.getByTestId("inline-ai-prompt") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "keep me" } });
    input.blur();
    expect(document.activeElement).not.toBe(input);

    pressCtrlK();

    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
    expect(input.value).toBe("keep me");
  });

  it("Escape closes the inline menu and returns focus to Monaco", async () => {
    renderShell();
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();

    pressCtrlK();
    expect(screen.getByTestId("inline-ai-menu")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });

    expect(screen.queryByTestId("inline-ai-menu")).toBeNull();
    expect(state.focus).toHaveBeenCalled();
  });

  it("Ctrl+K survives a stopPropagation listener between the editor and window", async () => {
    renderShell();
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();

    pressCtrlK();

    expect(screen.getByTestId("inline-ai-menu")).toBeTruthy();
  });

  it("Proofread and Edit with AI send preset prompts with the selection", async () => {
    renderShell();
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    selectLines(4, 9);

    await userEvent.click(await screen.findByRole("menuitem", { name: "Proofread" }));
    expect(chat.send).toHaveBeenCalledWith(
      PROOFREAD_PROMPT,
      "Medium",
      ["main.tex"],
      "Proofread selection",
      { path: "main.tex", startLine: 4, endLine: 9 },
    );

    selectLines(4, 9);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Edit with AI" }));
    expect(chat.send).toHaveBeenCalledWith(
      EDIT_SELECTION_PROMPT,
      "Medium",
      ["main.tex"],
      "Edit selection",
      { path: "main.tex", startLine: 4, endLine: 9 },
    );
  });

  it("Comment posts the selected quote and renders it in the info panel", async () => {
    fetchStub.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes("/comments")) {
        return new Response(
          JSON.stringify(init?.method === "POST" ? { comment } : { comments: [comment] }),
          { status: init?.method === "POST" ? 201 : 200 },
        );
      }
      return new Response("{}", { status: 200 });
    });
    renderShell();
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    selectLines(1, 1);

    await userEvent.click(await screen.findByRole("menuitem", { name: "Comment" }));

    await waitFor(() =>
      expect(
        fetchStub.mock.calls.some(
          ([url, init]) =>
            String(url).includes("/comments") && (init as RequestInit | undefined)?.method === "POST",
        ),
      ).toBe(true),
    );
    const post = fetchStub.mock.calls.find(
      ([url, init]) =>
        String(url).includes("/comments") && (init as RequestInit | undefined)?.method === "POST",
    )!;
    expect(JSON.parse(String(post[1]?.body))).toEqual({
      path: "main.tex",
      startLine: 1,
      endLine: 1,
      quote: DOC.content,
      body: expect.any(String),
    });
    expect(await screen.findByText(comment.body)).toBeTruthy();
  });

  it("Move to file refuses an existing path and creates a new file through the diff path", async () => {
    const created = { ...DOC, id: "d2", path: "moved.tex", content: "", updatedAt: "2026-11-29T01:00:00Z" };
    fetchStub.mockImplementation(async (url: string, init?: RequestInit) => {
      const target = String(url);
      const method = init?.method ?? "GET";
      if (target.includes("/documents") && method === "POST") {
        return new Response(JSON.stringify({ document: created }), { status: 201 });
      }
      if (target.includes("/documents/") && method === "PATCH") {
        return new Response(JSON.stringify({ document: { ...DOC, updatedAt: "2026-11-29T02:00:00Z" } }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });
    renderShell();
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    selectLines(1, 1);

    await userEvent.click(await screen.findByRole("menuitem", { name: "Move to file" }));
    await screen.findByRole("dialog", { name: "Move to file" });
    const input = screen.getByRole("textbox", { name: "Destination path" }) as HTMLInputElement;
    await userEvent.type(input, "main.tex");
    await userEvent.click(screen.getByRole("button", { name: "Move" }));
    await waitFor(() =>
      expect(
        screen.getAllByRole("alert").some((node) => node.textContent?.includes(DUPLICATE_PATH_MESSAGE)),
      ).toBe(true),
    );
    expect(
      fetchStub.mock.calls.filter(
        ([url, init]) =>
          String(url).includes("/documents") && (init as RequestInit | undefined)?.method === "POST",
      ),
    ).toHaveLength(0);

    await userEvent.clear(input);
    await userEvent.type(input, "moved.tex");
    await userEvent.click(screen.getByRole("button", { name: "Move" }));

    await waitFor(() =>
      expect(
        fetchStub.mock.calls.some(
          ([url, init]) =>
            String(url).includes("/documents") && (init as RequestInit | undefined)?.method === "POST",
        ),
      ).toBe(true),
    );
    const patches = fetchStub.mock.calls.filter(
      ([url, init]) =>
        String(url).includes("/documents/") && (init as RequestInit | undefined)?.method === "PATCH",
    );
    expect(patches.length).toBeGreaterThanOrEqual(2);
    const targetPatch = patches.find(([url]) => String(url).includes("/documents/d2"));
    const sourcePatch = patches.find(([url]) => String(url).includes("/documents/d1"));
    expect(JSON.parse(String(targetPatch?.[1]?.body)).content).toBe(DOC.content);
    expect(JSON.parse(String(sourcePatch?.[1]?.body)).content).toBe("");
    await waitFor(
      () => expect(screen.queryByRole("dialog", { name: "Move to file" })).toBeNull(),
      { timeout: 3000 },
    );
  });

  it("deletes the destination when the source PATCH fails", async () => {
    const created = { ...DOC, id: "d2", path: "moved.tex", content: "", updatedAt: "2026-11-29T01:00:00Z" };
    fetchStub.mockImplementation(async (url: string, init?: RequestInit) => {
      const target = String(url);
      const method = init?.method ?? "GET";
      if (target.includes("/documents") && method === "POST") {
        return new Response(JSON.stringify({ document: created }), { status: 201 });
      }
      if (target.includes("/documents/d1") && method === "PATCH") {
        return new Response("{}", { status: 409 });
      }
      if (target.includes("/documents/d2") && method === "PATCH") {
        return new Response(JSON.stringify({ updatedAt: "2026-11-29T02:00:00Z" }), { status: 200 });
      }
      if (target.includes("/documents/d2") && method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      return new Response("{}", { status: 200 });
    });
    renderShell();
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    selectLines(1, 1);

    await userEvent.click(await screen.findByRole("menuitem", { name: "Move to file" }));
    const input = screen.getByRole("textbox", { name: "Destination path" }) as HTMLInputElement;
    await userEvent.type(input, "moved.tex");
    await userEvent.click(screen.getByRole("button", { name: "Move" }));

    await waitFor(() =>
      expect(
        fetchStub.mock.calls.some(
          ([url, init]) =>
            String(url).includes("/documents/d2") && (init as RequestInit | undefined)?.method === "DELETE",
        ),
      ).toBe(true),
    );
    // The compensating delete removes the destination from the workspace, so
    // the user can retry the same path instead of hitting a duplicate guard.
    expect(screen.queryByText("moved.tex")).toBeNull();
    expect(await screen.findByText("conflict")).toBeTruthy();
  });

  it("refuses a create diff whose target already exists", async () => {
    chat.parts = [
      {
        type: "diff",
        id: "create-existing",
        messageId: "m-create",
        status: "pending",
        proposal: {
          path: "main.tex",
          kind: "create",
          hunks: [],
          originalHash: "unused",
          proposedContent: "overwrite",
          reason: "test",
        },
      },
    ];
    renderShell();
    await userEvent.click(screen.getByRole("button", { name: "Accept diff" }));

    await waitFor(() => expect(state.acceptResult).toMatchObject({ ok: false }));
    expect(String((state.acceptResult as { error?: string }).error)).toContain("already exists");
    expect(
      fetchStub.mock.calls.filter(
        ([url, init]) =>
          String(url).includes("/documents") &&
          ["POST", "PATCH"].includes((init as RequestInit | undefined)?.method ?? ""),
      ),
    ).toHaveLength(0);
  });

  it("ignores inline actions when the selection belongs to another open file", async () => {
    const notes: DocumentRecord = { ...DOC, id: "d2", path: "notes.tex", content: "notes" };
    fetchStub.mockImplementation(
      async () => new Response(JSON.stringify({ document: notes }), { status: 200 }),
    );
    renderShell({ documents: [...DOCS, notes] });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    // Capture the handler while main.tex is active: it carries that path in
    // its closure, simulating a selection reported just before a model swap.
    const staleHandler = state.selectionHandler!;
    await userEvent.click(screen.getByText("notes.tex"));
    await waitFor(() => expect(state.monacoProps?.path).toBe("notes.tex"));
    act(() => staleHandler({ startLine: 1, endLine: 1 }));

    await userEvent.click(await screen.findByRole("menuitem", { name: "Proofread" }));
    expect(chat.send).not.toHaveBeenCalled();
  });
});

describe("EditorClient live presence and collab status", () => {
  const invited = [{ name: "Invited Ada", colour: "#112233" }];

  beforeEach(() => {
    collab.status = "connected";
  });

  async function openShare(): Promise<void> {
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    await screen.findByRole("dialog", { name: 'Share "My Project"' });
  }

  it("does not show invited people as Here now when awareness is empty", async () => {
    collab.participants = [];
    renderShell({ collabEnabled: true, canInvite: true, participants: invited });
    await openShare();

    expect(screen.queryByText("Here now")).toBeNull();
    expect(screen.queryAllByTestId("presence-avatar")).toHaveLength(0);
  });

  it("shows only awareness participants as Here now, never the RSC list", async () => {
    collab.participants = [{ name: "Live Bea", colour: "#ff0044" }];
    renderShell({ collabEnabled: true, canInvite: true, participants: invited });
    await openShare();

    const dialog = screen.getByRole("dialog", { name: 'Share "My Project"' });
    const avatars = dialog.querySelectorAll('[data-testid="presence-avatar"]');
    expect(avatars).toHaveLength(1);
    expect(avatars[0]?.getAttribute("aria-label")).toBe("Live Bea");
    expect(screen.queryByText("Invited Ada")).toBeNull();
  });

  it("does not render Reconnecting when the room is connected", async () => {
    collab.status = "connected";
    renderShell({ collabEnabled: true });
    await screen.findByTestId("monaco-editor");

    expect(screen.queryByText("Reconnecting…")).toBeNull();
    expect(screen.queryByTestId("collab-status")).toBeNull();
  });

  it("renders Reconnecting while the room is reconnecting", async () => {
    collab.status = "reconnecting";
    renderShell({ collabEnabled: true });
    await screen.findByTestId("monaco-editor");

    expect(screen.getByText("Reconnecting…")).toBeTruthy();
  });

  it("renders Offline when the room is offline", async () => {
    collab.status = "offline";
    renderShell({ collabEnabled: true });
    await screen.findByTestId("monaco-editor");

    expect(screen.getByText("Offline")).toBeTruthy();
  });
});

describe("EditorClient formula preview", () => {
  const mathDoc: DocumentRecord = {
    ...DOC,
    content: [
      "Intro text.",
      "\\[",
      "  a^2 + b^2 = c^2",
      "\\]",
      "",
      "Inline $x + y$ here.",
      "\\[",
      "  E = mc^2",
      "\\]",
      "End.",
    ].join("\n"),
  };

  async function mountMath(overrides: ShellProps = {}) {
    const view = renderShell({
      documents: [mathDoc],
      initialDocument: mathDoc,
      ...overrides,
    });
    expect(await screen.findByTestId("monaco-editor")).toBeTruthy();
    // Fake timers only after the dynamic import has resolved: findBy's polling
    // needs real timers.
    vi.useFakeTimers();
    return view;
  }

  function moveCursor(lineNumber: number, column: number): void {
    act(() => state.cursorPositionHandler!({ lineNumber, column }));
  }

  async function settle(): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
  }

  it("refreshes on cursor move", async () => {
    await mountMath();

    moveCursor(3, 8);
    await settle();
    const first = screen.getByTestId("formula-preview");
    expect(first.querySelector(".katex")).toBeTruthy();
    expect(first.textContent).toContain("a");

    // Moving into a different math block replaces the rendered expression.
    moveCursor(8, 9);
    await settle();
    const second = screen.getByTestId("formula-preview");
    expect(second.textContent).toContain("mc");

    // Moving out of math hides the card instead of leaving a stale formula.
    moveCursor(1, 3);
    await settle();
    expect(screen.queryByTestId("formula-preview")).toBeNull();
  });

  it("close button hides", async () => {
    await mountMath();

    moveCursor(6, 12);
    await settle();
    expect(screen.getByTestId("formula-preview")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Close formula preview" }));
    expect(screen.queryByTestId("formula-preview")).toBeNull();

    // A later cursor move re-opens the preview for the new math block.
    moveCursor(3, 8);
    await settle();
    expect(screen.getByTestId("formula-preview")).toBeTruthy();
  });

  it("does not appear while Yjs is rebinding", async () => {
    collab.status = "reconnecting";
    await mountMath({ collabEnabled: true });

    moveCursor(3, 8);
    await settle();
    expect(screen.queryByTestId("formula-preview")).toBeNull();
  });

  it("cancels a pending preview when the active document changes", async () => {
    const plain: DocumentRecord = {
      ...DOC,
      id: "d2",
      path: "notes.tex",
      content: "Just prose.",
    };
    fetchStub.mockImplementation(
      async () => new Response(JSON.stringify({ document: plain }), { status: 200 }),
    );
    await mountMath({ documents: [mathDoc, plain] });

    moveCursor(3, 8);
    fireEvent.click(screen.getByText("notes.tex"));
    await act(async () => {
      await Promise.resolve();
    });
    await settle();

    expect(state.monacoProps?.path).toBe("notes.tex");
    expect(screen.queryByTestId("formula-preview")).toBeNull();
  });

  it("uses the current buffer when the timer fires", async () => {
    await mountMath();
    moveCursor(3, 8);

    // A peer rewrites the Y.Text without moving the caret; no cursor event
    // follows, so the debounced callback must read the new text itself.
    remoteYTextEdit("All plain prose now.");
    await settle();

    expect(screen.queryByTestId("formula-preview")).toBeNull();
  });

  it("uses the math span's display mode", async () => {
    await mountMath();

    moveCursor(6, 12);
    await settle();
    expect(
      screen.getByTestId("formula-preview").querySelector(".katex-display"),
    ).toBeNull();

    moveCursor(3, 8);
    await settle();
    expect(
      screen.getByTestId("formula-preview").querySelector(".katex-display"),
    ).toBeTruthy();
  });
});


describe("EditorClient contributor chat", () => {
  const TEAM_MESSAGES = [
    {
      id: "m1",
      authorName: "Ada Lovelace",
      authorColour: "#e0567b",
      body: "Ready for review.",
      createdAt: "2026-11-29T10:00:00.000Z",
    },
  ];

  it("fetches contributor messages and posts on Enter when team chat is enabled", async () => {
    fetchStub.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes("/messages")) {
        return init?.method === "POST"
          ? new Response("{}", { status: 201 })
          : new Response(JSON.stringify({ messages: TEAM_MESSAGES }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });
    renderShell({ teamChatEnabled: true, canPostTeamChat: true });
    await userEvent.click(screen.getByRole("tab", { name: "Chats" }));

    expect((await screen.findByTestId("team-message-m1")).textContent).toContain(
      "Ready for review.",
    );
    const input = screen.getByLabelText("Message team");
    await userEvent.type(input, "Thanks!{Enter}");
    await waitFor(() => {
      const post = fetchStub.mock.calls.find(
        (call) => String(call[0]).includes("/messages") && call[1]?.method === "POST",
      );
      expect(post).toBeDefined();
      expect(JSON.parse(String(post![1].body))).toEqual({ body: "Thanks!" });
    });
  });

  it("never opens team chat for a solo project", async () => {
    renderShell({ teamChatEnabled: false, canPostTeamChat: false });
    await userEvent.click(screen.getByRole("tab", { name: "Chats" }));
    expect(screen.queryByTestId("team-chat")).toBeNull();
    expect(
      fetchStub.mock.calls.some((call) => String(call[0]).includes("/messages")),
    ).toBe(false);
  });
});

