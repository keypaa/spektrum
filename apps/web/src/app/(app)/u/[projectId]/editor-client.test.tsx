// @vitest-environment jsdom
import { forwardRef, useEffect, useImperativeHandle, type ForwardedRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PREFERENCES } from "@spektrum/shared/preferences";
import { PreferencesProvider } from "@/components/preferences-provider";

// The client shell refreshes the RSC tree after a mutation; jsdom has no app
// router, so stub the one hook it uses.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

// jsdom cannot load Monaco; the dynamic import would otherwise pull the real
// module into the test.
const state = vi.hoisted(() => ({
  selectionHandler: null as null | ((range: unknown) => void),
  changeHandler: null as null | ((value: string) => void),
  cursorPositionHandler: null as
    | ((position: { lineNumber: number; column: number }) => void)
    | null,
  monacoProps: null as Record<string, unknown> | null,
  revealRange: vi.fn(),
  revealRanges: vi.fn(),
  pdfViewerProps: null as Record<string, unknown> | null,
  focus: vi.fn(),
  composerProps: null as Record<string, unknown> | null,
  flush: vi.fn(async () => undefined),
  autosaveOptions: null as Record<string, unknown> | null,
  loadValue: vi.fn(),
  acceptResult: null as unknown,
  /** Stand-in for the Monaco content widget's DOM node used by the menu. */
  inlineAnchor: null as HTMLDivElement | null,
}));

const synctex = vi.hoisted(() => ({
  map: null as import("@spektrum/shared/compile").SyncTexMap | null,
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
      state.cursorPositionHandler =
        (props.onCursorPosition as
          | ((position: { lineNumber: number; column: number }) => void)
          | undefined) ?? null;
      state.monacoProps = props;
      useImperativeHandle(ref, () => ({
        revealRange: state.revealRange,
        revealRanges: state.revealRanges,
        focus: state.focus,
        getValue: () => String(state.monacoProps?.value ?? ""),
        getPosition: () => null,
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

vi.mock("./use-autosave", () => ({
  useAutosave: (options: Record<string, unknown>) => {
    state.autosaveOptions = options;
    return {
      schedule: vi.fn(),
      flush: state.flush,
      isDirty: () => false,
    };
  },
}));

vi.mock("@/lib/synctex-client", () => ({
  fetchSyncTex: vi.fn(async () => synctex.map),
}));

import { EditorClient } from "./editor-client";
import { tabsStorageKey } from "./tabs/tabs";
import type { DocumentRecord } from "@/lib/documents";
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
  chat.parts = [];
  chat.send.mockClear();
  chat.reset.mockClear();
  state.acceptResult = null;
  state.autosaveOptions = null;
  state.loadValue.mockClear();
  fetchStub = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchStub);
});

const DOCS: DocumentRecord[] = [
  {
    id: "d1",
    path: "main.tex",
    kind: "tex",
    updatedAt: "2026-11-12T10:00:00.000Z",
    content: "\\documentclass{article}",
  },
];

const DOC: DocumentRecord = { ...DOCS[0]!, content: "\\documentclass{article}" };

function renderShell(overrides: Partial<React.ComponentProps<typeof EditorClient>> = {}) {
  return render(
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
        {...overrides}
      />
    </PreferencesProvider>,
  );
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
    pdfUrl: "/render.pdf",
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
    },
  ];
  const initialDocument: DocumentRecord = {
    ...docs[0]!,
    content: "first line\nsecond line\nHello world\nfourth line",
  };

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
      initialDocument,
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
      initialDocument,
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
      initialDocument,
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
      initialDocument,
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
      initialDocument,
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

  it("forces a fresh compile from the PDF refresh button", async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response("{}", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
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

    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));

    const call = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/compile"),
    );
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call![1]?.body))).toEqual({
      mainFile: "main.tex",
      force: true,
    });
  });

  it("does not auto-compile or offer Recompile to a read-only viewer", async () => {
    renderShell({ mainFilePath: "main.tex", role: "viewer", readOnly: true });
    await screen.findByTestId("monaco-editor");

    expect(screen.queryByRole("button", { name: "Recompile" })).toBeNull();
    expect(
      fetchStub.mock.calls.some(([url]) => String(url).includes("/compile")),
    ).toBe(false);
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
});
describe("EditorClient document switching", () => {
  const NOTES: DocumentRecord = {
    id: "d2",
    path: "notes.tex",
    kind: "tex",
    updatedAt: "2026-11-12T11:00:00.000Z",
    content: "",
  };

  it("uses the new tab's baseline as soon as it is active, before its content loads", async () => {
    // The GET for notes.tex stays in flight: the assertion must hold on the
    // tab switch alone, not on the load resolving.
    let releaseNotes: (response: Response) => void = () => {};
    fetchStub.mockImplementation(async (input: unknown) => {
      if (String(input).includes("path=notes.tex")) {
        return new Promise<Response>((resolve) => {
          releaseNotes = resolve;
        });
      }
      return new Response("{}", { status: 200 });
    });
    localStorage.setItem(
      tabsStorageKey("p1"),
      JSON.stringify({ open: ["main.tex", "notes.tex"], active: "main.tex" }),
    );
    renderShell({ documents: [...DOCS, NOTES], initialDocument: DOC });
    await userEvent.click(await screen.findByTestId("tab-notes.tex"));
    await waitFor(() =>
      expect(
        screen.getByTestId("tab-notes.tex").getAttribute("aria-selected"),
      ).toBe("true"),
    );
    const getBaseline = state.autosaveOptions?.getBaseline as () => string;
    // Before the fix a single baseline slot still held main.tex's updatedAt
    // here, so the first save of notes.tex was a guaranteed 409.
    expect(getBaseline()).toBe(NOTES.updatedAt);
    await act(async () => {
      releaseNotes(
        new Response(JSON.stringify({ document: NOTES }), { status: 200 }),
      );
      await Promise.resolve();
    });
  });

  it("ignores a conflict for a document that is no longer active", () => {
    renderShell();
    const onConflict = state.autosaveOptions?.onConflict as (
      doc: DocumentRecord,
    ) => void;
    // The active document is main.tex; a late 409 for notes.tex must not
    // reload its server copy into main's model.
    act(() => onConflict({ ...NOTES, content: "server notes" }));
    expect(state.loadValue).not.toHaveBeenCalled();
    // The active document's own conflict still reloads it.
    act(() =>
      onConflict({
        ...DOC,
        content: "server main",
        updatedAt: "2026-11-12T12:00:00.000Z",
      }),
    );
    expect(state.loadValue).toHaveBeenCalledWith("server main");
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

  async function mountMath(overrides: Partial<React.ComponentProps<typeof EditorClient>> = {}) {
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

    // The buffer changes without moving the caret; no cursor event follows,
    // so the debounced callback must read the new text itself.
    act(() => state.changeHandler!("All plain prose now."));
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
