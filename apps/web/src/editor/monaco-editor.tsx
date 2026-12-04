"use client";

// The Monaco editor island (spec §7.1–7.3). Created once per mount; documents
// are models keyed by their encoded path (`inmemory://spektrum/...`), swapped
// on `path` change with view-state save/restore. Preference changes go
// through `editor.updateOptions`; value changes through the imperative handle,
// never through re-creation.

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from "react";
import type { editor } from "monaco-editor";
import type { Preferences } from "@spektrum/shared/preferences";
import { applyHunks as applyHunksToText, type DiffHunk } from "@spektrum/shared/ai/diff";
import { monaco, setupMonacoEnvironment } from "./monaco-environment";
import { registerLanguages, languageForPath } from "./languages";
import { createEditorOptions } from "./options";
import { setMonacoBindingTarget } from "./monaco-bridge";

export interface MonacoEditorHandle {
  getValue(): string;
  setValue(value: string): void;
  /** Replace the content without scheduling a save (loading a document,
   *  conflict recovery — the content comes from the server). */
  loadValue(value: string): void;
  /** Apply jsdiff hunks to a document model, as one undo stop, without
   *  scheduling a save (the caller persists explicitly). */
  applyHunks(path: string, hunks: DiffHunk[]): void;
  focus(): void;
  getPosition(): { lineNumber: number; column: number } | null;
  setPosition(position: { lineNumber: number; column: number }): void;
  trigger(action: string): void;
  revealLine(line: number): void;
  /** Reveal and select a whole 1-based, inclusive line range. */
  revealRange(startLine: number, endLine: number): void;
  /** Reveal and select several ranges at once (PDF back-sync). Monaco keeps
   * only the last selection from repeated setSelection calls, so all ranges
   * must be installed in a single setSelections call. */
  revealRanges(ranges: Array<{ startLine: number; endLine: number }>): void;
  getEditor(): editor.IStandaloneCodeEditor | null;
}

const GHOST_HINT = "Press ctrl K to ask AI";

export interface MonacoEditorProps {
  path: string;
  value: string;
  language: string;
  theme: "crixet" | "crixet-light";
  preferences: Preferences;
  /** True until the document's content has been loaded: typing into the empty
   *  placeholder model would otherwise replace the real document. */
  readOnly?: boolean;
  onChange(value: string): void;
  /** Cursor moved to a 1-based line (SyncTeX forward sync). */
  onCursorChange?(line: number): void;
  /** Full 1-based cursor position, used for the floating formula preview. */
  onCursorPosition?(position: { lineNumber: number; column: number }): void;
  /** Selection changed; null means the user clicked without selecting. */
  onSelectionChange?(range: { startLine: number; endLine: number } | null): void;
  /** DOM node of the inline-menu content widget; null when the caret collapses.
   *  The shell portals its React overlay into this node. */
  onInlineMenuAnchor?(node: HTMLElement | null): void;
  /** True while the inline AI menu is open. An empty caret then keeps the
   *  widget anchored so the prompt row can sit at the cursor. */
  inlineMenuOpen?: boolean;
  /** Show the grey Ctrl+K hint as injected text on the caret's empty line. */
  showEmptyLineHint?: boolean;
  onReady?(): void;
  /** Right-click inside the editor (viewport coordinates). */
  onContextMenu?(point: { x: number; y: number }): void;
}

function modelUri(path: string) {
  return monaco.Uri.parse(
    `inmemory://spektrum/${path.split("/").map(encodeURIComponent).join("/")}`,
  );
}

export const MonacoEditor = forwardRef<MonacoEditorHandle, MonacoEditorProps>(
  function MonacoEditor(
    {
      path,
      value,
      language,
      theme,
      preferences,
      readOnly = false,
      onChange,
      onCursorChange,
      onCursorPosition,
      onSelectionChange,
      onInlineMenuAnchor,
      inlineMenuOpen = false,
      showEmptyLineHint = false,
      onReady,
      onContextMenu,
    },
    ref,
  ) {
    const hostRef = useRef<HTMLDivElement>(null);
    const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
    const modelsRef = useRef(new Map<string, editor.ITextModel>());
    const viewStatesRef = useRef(new Map<string, editor.ICodeEditorViewState | null>());
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const onCursorChangeRef = useRef(onCursorChange);
    onCursorChangeRef.current = onCursorChange;
    const onCursorPositionRef = useRef(onCursorPosition);
    onCursorPositionRef.current = onCursorPosition;
    const onSelectionChangeRef = useRef(onSelectionChange);
    onSelectionChangeRef.current = onSelectionChange;
    const onInlineMenuAnchorRef = useRef(onInlineMenuAnchor);
    onInlineMenuAnchorRef.current = onInlineMenuAnchor;
    // The content widget is registered once per editor mount and only its
    // anchor position changes, so Yjs rebinds and model swaps cannot orphan it.
    const inlinePositionRef = useRef<{ lineNumber: number; column: number } | null>(
      null,
    );
    const inlineWidgetRef = useRef<editor.IContentWidget | null>(null);
    const lastCursorPositionRef = useRef<{ lineNumber: number; column: number } | null>(
      null,
    );
    const inlineMenuOpenRef = useRef(inlineMenuOpen);
    inlineMenuOpenRef.current = inlineMenuOpen;
    const showEmptyLineHintRef = useRef(showEmptyLineHint);
    showEmptyLineHintRef.current = showEmptyLineHint;
    const ghostHintRef = useRef<editor.IEditorDecorationsCollection | null>(null);
    // Yjs rebinds and model swaps move the caret programmatically; those
    // cursor events must not drive the formula preview.
    const suppressCursorRef = useRef(0);
  // Suppress the change event for programmatic value replacement (loading a
  // document, conflict recovery) — those must not schedule a save of content
  // the server already has.
  const applyingExternal = useRef(false);

    // Injected text is editor-owned and auto-cleared on a model swap, so a
    // single collection per mount (re-applied from current state) cannot be
    // orphaned by Yjs rebinds. All inputs are refs, keeping this stable.
    const updateGhostHint = useCallback(() => {
      const editor = editorRef.current;
      const collection = ghostHintRef.current;
      if (!editor || !collection) return;
      const model = editor.getModel();
      const position = editor.getPosition() ?? lastCursorPositionRef.current;
      if (
        !showEmptyLineHintRef.current ||
        !model ||
        !position ||
        model.getLineContent(position.lineNumber).trim() !== ""
      ) {
        collection.clear();
        return;
      }
      collection.set([
        {
          range: {
            startLineNumber: position.lineNumber,
            startColumn: position.column,
            endLineNumber: position.lineNumber,
            endColumn: position.column,
          },
          options: {
            // The range is collapsed on an empty line; Monaco drops collapsed
            // injected text unless this is set.
            showIfCollapsed: true,
            after: {
              content: GHOST_HINT,
              inlineClassName: "spektrum-ghost-hint",
            },
          },
        },
      ]);
    }, []);

    // Create the editor once; themes are registered by the environment setup.
    useEffect(() => {
      setupMonacoEnvironment();
      // Grammars, configuration and folding must be registered before the
      // first model is created.
      registerLanguages(monaco);
      const el = hostRef.current;
      if (!el) return;

      const editor = monaco.editor.create(
        el,
        createEditorOptions(preferences, theme === "crixet"),
      );
      editorRef.current = editor;
      ghostHintRef.current = editor.createDecorationsCollection();
      // Suppress Monaco's own context menu; the app renders a custom one.
      editor.updateOptions({ contextmenu: false });
      const onContextMenuEvent = (e: MouseEvent) => {
        e.preventDefault();
        onContextMenu?.({ x: e.clientX, y: e.clientY });
      };
      el.addEventListener("contextmenu", onContextMenuEvent);
      // Debug/test seam (non-production only): the page's own editor
      // instance. The e2e folding/autosave checks use it.
      if (process.env.NODE_ENV !== "production") {
        (window as unknown as { __spektrum_editor?: unknown }).__spektrum_editor =
          editor;
      }

      const model = monaco.editor.createModel(
        value,
        languageForPath(path),
        modelUri(path),
      );
      modelsRef.current.set(path, model);
      editor.setModel(model);
      // The collaboration hook binds to this model through the bridge; it is
      // published here (and on every path swap) rather than passed as a prop.
      setMonacoBindingTarget({ editor, model });
      editor.onDidChangeModelContent(() => {
        updateGhostHint();
        if (applyingExternal.current) return;
        const current = editor.getModel();
        if (current) onChangeRef.current(current.getValue());
      });
      const inlineAnchorNode = document.createElement("div");
      inlineAnchorNode.setAttribute("data-testid", "inline-ai-anchor");
      inlineAnchorNode.style.display = "none";
      const inlineWidget: editor.IContentWidget = {
        getId: () => "spektrum.inlineAiMenu",
        getDomNode: () => inlineAnchorNode,
        getPosition: () => {
          const position = inlinePositionRef.current;
          return position
            ? {
                position,
                // The card is tall; near the bottom it must flip above the
                // caret instead of being clipped by the editor viewport.
                preference: [
                  monaco.editor.ContentWidgetPositionPreference.BELOW,
                  monaco.editor.ContentWidgetPositionPreference.ABOVE,
                ],
              }
            : null;
        },
        // Let the card render outside the editor's overflow guard.
        allowEditorOverflow: true,
      };
      editor.addContentWidget(inlineWidget);
      inlineWidgetRef.current = inlineWidget;

      editor.onDidChangeCursorPosition((event) => {
        lastCursorPositionRef.current = {
          lineNumber: event.position.lineNumber,
          column: event.position.column,
        };
        updateGhostHint();
        onCursorChangeRef.current?.(event.position.lineNumber);
        if (suppressCursorRef.current === 0) {
          onCursorPositionRef.current?.({
            lineNumber: event.position.lineNumber,
            column: event.position.column,
          });
        }
      });
      editor.onDidChangeCursorSelection((event) => {
        const selection = event.selection;
        if (selection.isEmpty()) {
          if (inlineMenuOpenRef.current && lastCursorPositionRef.current) {
            inlinePositionRef.current = lastCursorPositionRef.current;
            inlineAnchorNode.style.display = "";
            editor.layoutContentWidget(inlineWidget);
            onInlineMenuAnchorRef.current?.(inlineAnchorNode);
          } else {
            inlinePositionRef.current = null;
            inlineAnchorNode.style.display = "none";
            onInlineMenuAnchorRef.current?.(null);
          }
          onSelectionChangeRef.current?.(null);
          return;
        }
        const start = selection.getStartPosition();
        const end = selection.getEndPosition();
        inlinePositionRef.current = {
          lineNumber: start.lineNumber,
          column: start.column,
        };
        inlineAnchorNode.style.display = "";
        editor.layoutContentWidget(inlineWidget);
        onSelectionChangeRef.current?.({
          startLine: start.lineNumber,
          endLine: end.lineNumber,
        });
        onInlineMenuAnchorRef.current?.(inlineAnchorNode);
      });
      onReady?.();

      return () => {
        el.removeEventListener("contextmenu", onContextMenuEvent);
        onInlineMenuAnchorRef.current?.(null);
        ghostHintRef.current?.clear();
        ghostHintRef.current = null;
        editor.removeContentWidget(inlineWidget);
        inlineWidgetRef.current = null;
        setMonacoBindingTarget(null);
        editor.dispose();
        for (const m of modelsRef.current.values()) m.dispose();
        modelsRef.current.clear();
        viewStatesRef.current.clear();
        editorRef.current = null;
      };
      // The editor is created once per mount; `preferences`/`theme` changes
      // are applied by the effects below.
    }, []);

    // Swap models when the path changes.
    useEffect(() => {
      const editor = editorRef.current;
      if (!editor) return;
      const current = editor.getModel();
      if (current && current.uri.toString() === modelUri(path).toString()) return;
      if (current) {
        viewStatesRef.current.set(path, editor.saveViewState());
      }
      let model = modelsRef.current.get(path);
      if (!model) {
        model = monaco.editor.createModel(
          "",
          language || languageForPath(path),
          modelUri(path),
        );
        modelsRef.current.set(path, model);
      }
      suppressCursorRef.current++;
      try {
        editor.setModel(model);
      } finally {
        suppressCursorRef.current--;
      }
      setMonacoBindingTarget({ editor, model });
      // Monaco auto-clears an editor-owned collection on setModel; reset our
      // bookkeeping and re-apply against the new model's empty-line state.
      ghostHintRef.current?.clear();
      updateGhostHint();
      const saved = viewStatesRef.current.get(path);
      if (saved) editor.restoreViewState(saved);
      // The widget survives the model swap; its anchor must be laid out again
      // against the new model or it can linger at the previous file's cursor.
      if (inlineWidgetRef.current) editor.layoutContentWidget(inlineWidgetRef.current);
      editor.focus();
    }, [path]);

    // The editor is read-only until the document's content has been loaded, so
    // a keystroke during page load cannot replace a real document with what
    // was typed.
    useEffect(() => {
      editorRef.current?.updateOptions({ readOnly });
    }, [readOnly]);

    // Ctrl+K can open the menu without a fresh cursor event. Anchor the
    // already-registered widget at the current caret in that case too.
    useEffect(() => {
      if (!inlineMenuOpen) return;
      // A live selection already anchored the widget at its start; opening the
      // menu must not jump it to the caret.
      if (inlinePositionRef.current) return;
      const editor = editorRef.current;
      const widget = inlineWidgetRef.current;
      if (!editor || !widget) return;
      const node = widget.getDomNode();
      const position = lastCursorPositionRef.current ?? editor.getPosition();
      if (!position) return;
      inlinePositionRef.current = {
        lineNumber: position.lineNumber,
        column: position.column,
      };
      node.style.display = "";
      editor.layoutContentWidget(widget);
      onInlineMenuAnchorRef.current?.(node);
    }, [inlineMenuOpen]);

    // The shell toggles the hint (AI availability / preview) without a caret
    // event, so re-evaluate it when the flag changes.
    useEffect(() => {
      updateGhostHint();
    }, [showEmptyLineHint, updateGhostHint]);

    // Apply preference changes without re-creating the editor.
    useEffect(() => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.updateOptions({
        wordWrap: preferences.disableWordWrap ? "off" : "on",
        fontSize: preferences.editorFontSize,
        stickyScroll: { enabled: !preferences.disableStickyScroll },
      });
    }, [preferences]);

    // Apply the theme without re-creating the editor.
    useEffect(() => {
      monaco.editor.setTheme(theme);
    }, [theme]);

    // Vim (D42): monaco-vim 0.4.4's ESM and UMD builds both import
    // `monaco-editor/esm/vs/editor/editor.api`, which does not resolve under
    // monaco-editor 0.57's exports map ("./*.js": "./esm/vs/*.js"). The spike
    // therefore failed: the toggle is stored but inert in Phase 2, and
    // monaco-vim is not imported. Appendix D records the limitation.

    useImperativeHandle(
      ref,
      (): MonacoEditorHandle => ({
        getValue: () => editorRef.current?.getValue() ?? "",
        setValue: (v) => {
          const editor = editorRef.current;
          const model = editor?.getModel();
          if (editor && model) {
            editor.pushUndoStop();
            model.pushEditOperations(
              [],
              [{ range: model.getFullModelRange(), text: v }],
              () => null,
            );
            editor.pushUndoStop();
          }
        },
        loadValue: (v) => {
          const editor = editorRef.current;
          const model = editor?.getModel();
          if (editor && model) {
            applyingExternal.current = true;
            editor.pushUndoStop();
            model.pushEditOperations(
              [],
              [{ range: model.getFullModelRange(), text: v }],
              () => null,
            );
            editor.pushUndoStop();
            applyingExternal.current = false;
          }
        },
        applyHunks: (path, hunks) => {
          const editor = editorRef.current;
          const model = modelsRef.current.get(path);
          if (!editor || !model) return;
          const next = applyHunksToText(model.getValue(), hunks);
          applyingExternal.current = true;
          editor.pushUndoStop();
          model.pushEditOperations(
            [],
            [{ range: model.getFullModelRange(), text: next }],
            () => null,
          );
          editor.pushUndoStop();
          applyingExternal.current = false;
        },
        focus: () => editorRef.current?.focus(),
        getPosition: () => {
          const pos = editorRef.current?.getPosition();
          return pos ? { lineNumber: pos.lineNumber, column: pos.column } : null;
        },
        setPosition: (p) => {
          editorRef.current?.setPosition(p);
          editorRef.current?.revealPositionInCenter(p);
        },
        trigger: (action) => {
          editorRef.current?.trigger("spektrum", action, null);
        },
        revealLine: (line) => {
          const editor = editorRef.current;
          if (!editor) return;
          editor.revealLineInCenter(line);
          editor.setPosition({ lineNumber: line, column: 1 });
        },
        revealRange: (startLine, endLine) => {
          const editor = editorRef.current;
          if (!editor) return;
          editor.revealLineInCenter(startLine);
          editor.setSelection({
            startLineNumber: startLine,
            startColumn: 1,
            endLineNumber: endLine,
            endColumn: 1,
          });
        },
        revealRanges: (ranges) => {
          const editor = editorRef.current;
          if (!editor || ranges.length === 0) return;
          editor.revealLineInCenter(ranges[0]!.startLine);
          editor.setSelections(
            ranges.map(({ startLine, endLine }) => ({
              startLineNumber: startLine,
              startColumn: 1,
              endLineNumber: endLine,
              endColumn: 1,
              selectionStartLineNumber: startLine,
              selectionStartColumn: 1,
              positionLineNumber: endLine,
              positionColumn: 1,
            })),
          );
        },
        getEditor: () => editorRef.current,
      }),
      [],
    );

    return (
      <div className="flex h-full min-h-0 flex-col">
        <div
          ref={hostRef}
          data-testid="monaco-editor"
          className="min-h-0 flex-1 overflow-hidden"
        />
      </div>
    );
  },
);