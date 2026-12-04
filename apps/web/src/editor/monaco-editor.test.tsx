// @vitest-environment jsdom
import { createRef } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PREFERENCES } from "@spektrum/shared/preferences";
import { monaco } from "@/editor/monaco-environment";

const state = vi.hoisted(() => ({
  model: null as null | {
    pushEditOperations: ReturnType<typeof vi.fn>;
    getLineContent: ReturnType<typeof vi.fn>;
  },
  editor: null as null | {
    updateOptions: ReturnType<typeof vi.fn>;
    revealLineInCenter: ReturnType<typeof vi.fn>;
    setSelection: ReturnType<typeof vi.fn>;
    setSelections: ReturnType<typeof vi.fn>;
    addContentWidget: ReturnType<typeof vi.fn>;
    removeContentWidget: ReturnType<typeof vi.fn>;
    layoutContentWidget: ReturnType<typeof vi.fn>;
    getPosition: ReturnType<typeof vi.fn>;
  },
  decorations: null as null | {
    set: ReturnType<typeof vi.fn>;
    clear: ReturnType<typeof vi.fn>;
  },
  contentHandler: null as null | (() => void),
  selectionHandler: null as null | ((event: unknown) => void),
  cursorHandler: null as null | ((event: unknown) => void),
}));

vi.mock("@/editor/monaco-environment", () => {
  const model = {
    uri: { toString: () => "inmemory://spektrum/main.tex" },
    getValue: vi.fn(() => "a\nb\nc\n"),
    getFullModelRange: vi.fn(() => ({ startLineNumber: 1 })),
    pushEditOperations: vi.fn(),
    getLineContent: vi.fn(() => ""),
    getPositionAt: vi.fn((pos: { lineNumber: number }) => ({
      lineNumber: pos.lineNumber,
    })),
    dispose: vi.fn(),
  };
  const editor = {
    setModel: vi.fn(),
    getModel: vi.fn(() => model),
    updateOptions: vi.fn(),
    onDidChangeModelContent: vi.fn((handler: () => void) => {
      state.contentHandler = handler;
      return { dispose: vi.fn() };
    }),
    onDidChangeCursorPosition: vi.fn((handler: (event: unknown) => void) => {
      state.cursorHandler = handler;
      return { dispose: vi.fn() };
    }),
    onDidChangeCursorSelection: vi.fn((handler: (event: unknown) => void) => {
      state.selectionHandler = handler;
      return { dispose: vi.fn() };
    }),
    createDecorationsCollection: vi.fn(() => {
      const collection = { set: vi.fn(), clear: vi.fn() };
      state.decorations = collection;
      return collection;
    }),
    addContentWidget: vi.fn(),
    removeContentWidget: vi.fn(),
    layoutContentWidget: vi.fn(),
    setSelection: vi.fn(),
    setSelections: vi.fn(),
    pushUndoStop: vi.fn(),
    focus: vi.fn(),
    dispose: vi.fn(),
    saveViewState: vi.fn(() => null),
    restoreViewState: vi.fn(),
    getPosition: vi.fn(() => null),
    setPosition: vi.fn(),
    revealPositionInCenter: vi.fn(),
    revealLineInCenter: vi.fn(),
    trigger: vi.fn(),
  };
  state.model = model;
  state.editor = editor;
  return {
    monaco: {
      Uri: { parse: (value: string) => ({ toString: () => value }) },
      editor: {
        create: vi.fn(() => editor),
        createModel: vi.fn(() => model),
        setTheme: vi.fn(),
        ContentWidgetPositionPreference: { BELOW: 1, ABOVE: 2 },
      },
    },
    setupMonacoEnvironment: vi.fn(),
  };
});

vi.mock("@/editor/languages", () => ({
  registerLanguages: vi.fn(),
  languageForPath: () => "plaintext",
}));
vi.mock("@/editor/options", () => ({ createEditorOptions: () => ({}) }));

import { MonacoEditor, type MonacoEditorHandle } from "./monaco-editor";

afterEach(() => {
  vi.clearAllMocks();
  // mockReturnValue survives clearAllMocks; reset the caret position so each
  // test starts from the fallback path unless it opts into getPosition().
  state.editor?.getPosition.mockReturnValue(null);
});

const HUNKS = [
  { oldStart: 2, oldLines: 1, newStart: 2, newLines: 1, lines: ["-b", "+B"] },
];

describe("MonacoEditor selection", () => {
  const props = {
    path: "main.tex",
    value: "a\nb\nc\n",
    language: "latex",
    theme: "crixet" as const,
    preferences: DEFAULT_PREFERENCES,
    onChange: vi.fn(),
  };

  it("reports 1-based lines for a non-empty selection and null for an empty one", () => {
    const onSelectionChange = vi.fn();
    render(<MonacoEditor {...props} onSelectionChange={onSelectionChange} />);
    act(() => {
      state.selectionHandler!({
        selection: {
          isEmpty: () => false,
          getStartPosition: () => ({ lineNumber: 55, column: 1 }),
          getEndPosition: () => ({ lineNumber: 112, column: 4 }),
        },
      });
    });
    expect(onSelectionChange).toHaveBeenCalledWith({
      startLine: 55,
      endLine: 112,
    });
    act(() => {
      state.selectionHandler!({ selection: { isEmpty: () => true } });
    });
    expect(onSelectionChange).toHaveBeenLastCalledWith(null);
  });

  it("anchors the inline menu content widget at a non-empty selection", () => {
    const onInlineMenuAnchor = vi.fn();
    render(<MonacoEditor {...props} onInlineMenuAnchor={onInlineMenuAnchor} />);
    expect(state.editor!.addContentWidget).toHaveBeenCalledTimes(1);
    const widget = state.editor!.addContentWidget.mock.calls[0]![0] as {
      getDomNode(): HTMLElement;
      getPosition(): { position: { lineNumber: number; column: number } } | null;
    };
    expect(widget.getDomNode().getAttribute("data-testid")).toBe("inline-ai-anchor");
    expect(widget.getPosition()).toBeNull();

    act(() => {
      state.selectionHandler!({
        selection: {
          isEmpty: () => false,
          getStartPosition: () => ({ lineNumber: 7, column: 3 }),
          getEndPosition: () => ({ lineNumber: 9, column: 4 }),
        },
      });
    });
    expect(widget.getPosition()).toMatchObject({
      position: { lineNumber: 7, column: 3 },
    });
    expect(state.editor!.layoutContentWidget).toHaveBeenCalledWith(widget);
    expect(onInlineMenuAnchor).toHaveBeenLastCalledWith(widget.getDomNode());

    act(() => {
      state.selectionHandler!({ selection: { isEmpty: () => true } });
    });
    expect(widget.getPosition()).toBeNull();
    expect(onInlineMenuAnchor).toHaveBeenLastCalledWith(null);
  });

  it("lets the inline card flip above the caret and overflow the editor", () => {
    render(<MonacoEditor {...props} inlineMenuOpen />);
    const widget = state.editor!.addContentWidget.mock.calls[0]![0] as {
      getPosition(): { preference: number[] } | null;
      allowEditorOverflow?: boolean;
    };

    act(() => {
      state.cursorHandler!({ position: { lineNumber: 3, column: 5 } });
      state.selectionHandler!({ selection: { isEmpty: () => true } });
    });

    expect(widget.getPosition()?.preference).toEqual([
      monaco.editor.ContentWidgetPositionPreference.BELOW,
      monaco.editor.ContentWidgetPositionPreference.ABOVE,
    ]);
    expect(widget.allowEditorOverflow).toBe(true);
  });

  it("anchors the inline menu at the caret when opened with an empty selection", () => {
    const onInlineMenuAnchor = vi.fn();
    render(
      <MonacoEditor {...props} inlineMenuOpen onInlineMenuAnchor={onInlineMenuAnchor} />,
    );
    const widget = state.editor!.addContentWidget.mock.calls[0]![0] as {
      getDomNode(): HTMLElement;
      getPosition(): { position: { lineNumber: number; column: number } } | null;
    };

    act(() => {
      state.cursorHandler!({ position: { lineNumber: 3, column: 5 } });
      state.selectionHandler!({ selection: { isEmpty: () => true } });
    });

    expect(widget.getPosition()).toMatchObject({
      position: { lineNumber: 3, column: 5 },
    });
    expect(onInlineMenuAnchor).toHaveBeenLastCalledWith(widget.getDomNode());
  });

  it("keeps the selection anchor when the inline menu opens during a selection", () => {
    const onInlineMenuAnchor = vi.fn();
    const view = render(
      <MonacoEditor {...props} onInlineMenuAnchor={onInlineMenuAnchor} />,
    );
    const widget = state.editor!.addContentWidget.mock.calls[0]![0] as {
      getDomNode(): HTMLElement;
      getPosition(): { position: { lineNumber: number; column: number } } | null;
    };

    act(() => {
      state.cursorHandler!({ position: { lineNumber: 3, column: 5 } });
      state.selectionHandler!({
        selection: {
          isEmpty: () => false,
          getStartPosition: () => ({ lineNumber: 7, column: 3 }),
          getEndPosition: () => ({ lineNumber: 9, column: 4 }),
        },
      });
    });
    expect(widget.getPosition()).toMatchObject({
      position: { lineNumber: 7, column: 3 },
    });

    view.rerender(
      <MonacoEditor {...props} inlineMenuOpen onInlineMenuAnchor={onInlineMenuAnchor} />,
    );

    expect(widget.getPosition()).toMatchObject({
      position: { lineNumber: 7, column: 3 },
    });
  });

  it("hides the empty-selection anchor when the inline menu is closed", () => {
    const onInlineMenuAnchor = vi.fn();
    const view = render(
      <MonacoEditor {...props} inlineMenuOpen onInlineMenuAnchor={onInlineMenuAnchor} />,
    );
    const widget = state.editor!.addContentWidget.mock.calls[0]![0] as {
      getDomNode(): HTMLElement;
      getPosition(): { position: { lineNumber: number; column: number } } | null;
    };
    act(() => {
      state.cursorHandler!({ position: { lineNumber: 3, column: 5 } });
      state.selectionHandler!({ selection: { isEmpty: () => true } });
    });
    expect(widget.getPosition()).toMatchObject({
      position: { lineNumber: 3, column: 5 },
    });

    view.rerender(
      <MonacoEditor
        {...props}
        inlineMenuOpen={false}
        onInlineMenuAnchor={onInlineMenuAnchor}
      />,
    );
    act(() => {
      state.selectionHandler!({ selection: { isEmpty: () => true } });
    });

    expect(widget.getPosition()).toBeNull();
    expect(onInlineMenuAnchor).toHaveBeenLastCalledWith(null);
  });

  it("reports the full cursor position for the formula preview", () => {
    const onCursorPosition = vi.fn();
    render(<MonacoEditor {...props} onCursorPosition={onCursorPosition} />);
    act(() => {
      state.cursorHandler!({ position: { lineNumber: 4, column: 12 } });
    });
    expect(onCursorPosition).toHaveBeenCalledWith({ lineNumber: 4, column: 12 });
  });

  it("applies every PDF back-sync range in a single setSelections call", () => {
    const ref = createRef<MonacoEditorHandle>();
    render(<MonacoEditor {...props} ref={ref} />);
    ref.current!.revealRanges([
      { startLine: 3, endLine: 4 },
      { startLine: 7, endLine: 8 },
    ]);
    expect(state.editor!.revealLineInCenter).toHaveBeenCalledWith(3);
    expect(state.editor!.setSelections).toHaveBeenCalledWith([
      expect.objectContaining({
        startLineNumber: 3,
        endLineNumber: 4,
        selectionStartLineNumber: 3,
        positionLineNumber: 4,
      }),
      expect.objectContaining({
        startLineNumber: 7,
        endLineNumber: 8,
        selectionStartLineNumber: 7,
        positionLineNumber: 8,
      }),
    ]);
    // revealRange is a convenience wrapper, not the multi-range path.
    expect(state.editor!.setSelection).not.toHaveBeenCalled();
  });

  it("reveals and selects a whole line range", () => {
    const ref = createRef<MonacoEditorHandle>();
    render(<MonacoEditor {...props} ref={ref} />);
    ref.current!.revealRange(55, 112);
    expect(state.editor!.revealLineInCenter).toHaveBeenCalledWith(55);
    expect(state.editor!.setSelection).toHaveBeenCalledWith(
      expect.objectContaining({ startLineNumber: 55, endLineNumber: 112 }),
    );
  });
});

describe("MonacoEditor loading gate", () => {
  it("applies readOnly when the document has not loaded yet", () => {
    render(
      <MonacoEditor
        path="main.tex"
        value=""
        language="latex"
        theme="crixet"
        preferences={DEFAULT_PREFERENCES}
        readOnly
        onChange={vi.fn()}
      />,
    );
    // Typing into the empty placeholder model would replace the real document
    // with whatever was typed, so the editor must be read-only until load.
    expect(state.editor!.updateOptions).toHaveBeenCalledWith({ readOnly: true });
  });

  it("is editable once readOnly is false", () => {
    const view = render(
      <MonacoEditor
        path="main.tex"
        value=""
        language="latex"
        theme="crixet"
        preferences={DEFAULT_PREFERENCES}
        readOnly
        onChange={vi.fn()}
      />,
    );
    view.rerender(
      <MonacoEditor
        path="main.tex"
        value="loaded"
        language="latex"
        theme="crixet"
        preferences={DEFAULT_PREFERENCES}
        readOnly={false}
        onChange={vi.fn()}
      />,
    );
    expect(state.editor!.updateOptions).toHaveBeenLastCalledWith({ readOnly: false });
  });
});

describe("MonacoEditor handle", () => {
  it("applyHunks applies the hunks, pushes undo and does not schedule a save", () => {
    const ref = createRef<MonacoEditorHandle>();
    const onChange = vi.fn();
    render(
      <MonacoEditor
        ref={ref}
        path="main.tex"
        value="a\nb\nc\n"
        language="latex"
        theme="crixet"
        preferences={DEFAULT_PREFERENCES}
        onChange={onChange}
      />,
    );

    ref.current!.applyHunks("main.tex", HUNKS);

    const model = state.model!;
    expect(model.pushEditOperations).toHaveBeenCalled();
    expect(model.pushEditOperations.mock.calls[0]![1][0].text).toBe("a\nB\nc\n");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("MonacoEditor empty-line hint", () => {
  const props = {
    path: "main.tex",
    value: "a\nb\nc\n",
    language: "latex",
    theme: "crixet" as const,
    preferences: DEFAULT_PREFERENCES,
    onChange: vi.fn(),
  };

  it("shows the grey Ctrl+K hint on an empty line when enabled", () => {
    render(<MonacoEditor {...props} showEmptyLineHint />);
    state.model!.getLineContent.mockReturnValue("");
    act(() => {
      state.cursorHandler!({ position: { lineNumber: 2, column: 1 } });
    });

    const set = state.decorations!.set;
    expect(set).toHaveBeenCalled();
    const decoration = set.mock.calls.at(-1)![0][0];
    expect(decoration.options.showIfCollapsed).toBe(true);
    expect(decoration.options.after).toEqual({
      content: "Press ctrl K to ask AI",
      inlineClassName: "spektrum-ghost-hint",
    });
    expect(decoration.range).toMatchObject({
      startLineNumber: 2,
      endLineNumber: 2,
    });
  });

  it("hides the hint on a non-empty line and when disabled", () => {
    const view = render(<MonacoEditor {...props} showEmptyLineHint />);
    state.model!.getLineContent.mockReturnValue("\\documentclass");
    act(() => {
      state.cursorHandler!({ position: { lineNumber: 2, column: 1 } });
    });
    expect(state.decorations!.clear).toHaveBeenCalled();

    const clearCount = state.decorations!.clear.mock.calls.length;
    view.rerender(<MonacoEditor {...props} showEmptyLineHint={false} />);
    expect(state.decorations!.clear.mock.calls.length).toBeGreaterThan(clearCount);
  });

  it("clears and re-applies the hint on the new caret line across a model swap", () => {
    // A realistic editor position: after the swap the hint must follow the
    // editor's caret, not the line from the pre-swap cursor event.
    state.editor!.getPosition.mockReturnValue({ lineNumber: 4, column: 1 });
    const view = render(<MonacoEditor {...props} showEmptyLineHint />);
    state.model!.getLineContent.mockReturnValue("");
    act(() => {
      state.cursorHandler!({ position: { lineNumber: 2, column: 1 } });
    });
    expect(state.decorations!.set).toHaveBeenCalled();

    const clearCount = state.decorations!.clear.mock.calls.length;
    view.rerender(<MonacoEditor {...props} path="other.tex" showEmptyLineHint />);
    expect(state.decorations!.clear.mock.calls.length).toBeGreaterThan(clearCount);

    const decoration = state.decorations!.set.mock.calls.at(-1)![0][0];
    expect(decoration.range).toMatchObject({
      startLineNumber: 4,
      endLineNumber: 4,
    });
    expect(decoration.options.showIfCollapsed).toBe(true);
    expect(decoration.options.after).toEqual({
      content: "Press ctrl K to ask AI",
      inlineClassName: "spektrum-ghost-hint",
    });
  });

  it("reads editor.getPosition() when no cursor event has fired", () => {
    state.editor!.getPosition.mockReturnValue({ lineNumber: 7, column: 3 });
    render(<MonacoEditor {...props} showEmptyLineHint />);
    state.model!.getLineContent.mockReturnValue("");

    const decoration = state.decorations!.set.mock.calls.at(-1)![0][0];
    expect(decoration.range).toMatchObject({
      startLineNumber: 7,
      endLineNumber: 7,
    });
    expect(decoration.options.after.content).toBe("Press ctrl K to ask AI");
  });

  it("clears the hint when model content makes the caret line non-empty", () => {
    render(<MonacoEditor {...props} showEmptyLineHint />);
    state.model!.getLineContent.mockReturnValue("");
    act(() => {
      state.cursorHandler!({ position: { lineNumber: 3, column: 1 } });
    });
    expect(state.decorations!.set).toHaveBeenCalled();

    state.model!.getLineContent.mockReturnValue("\\documentclass");
    act(() => {
      state.contentHandler!();
    });
    expect(state.decorations!.clear).toHaveBeenCalled();
  });
});