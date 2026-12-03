"use client";

// The editor shell (spec §6.3; measured geometry in
// zenno/recon/extracted/editor-ui.md §1.1–1.6). Three columns:
// sidebar 442 / centre flex min 480 / right pane 677, with the capture's 16 px
// page-scrollbar strip reserved on the right. The centre column is an 84 px
// header block (64 px tab row + 2 px rule + 16 px icon strip + 2 px rule), the
// editor area and the 88 px composer slot.

import type { ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import type {
  DocumentRecord,
  DocumentSummary,
} from "@/lib/documents";
import type { ProjectRole } from "@/lib/access";
import { canUseRoom } from "@/lib/collab-eligibility";
import {
  createDocumentRequest,
  deleteDocumentRequest,
  getDocumentRequest,
  renameDocumentRequest,
  uploadDocumentsRequest,
} from "@/lib/document-client";
import { saveDocumentRequest, type SaveResult } from "@/lib/save-document";
import {
  useAwarenessParticipants,
  useCollabDocument,
} from "@/lib/use-collab-document";
import { usePreferences } from "@/components/preferences-provider";
import { ProjectSidebar } from "./sidebar/project-sidebar";
import type { ChatThreadSummary } from "./sidebar/chat-list";
import type { TeamChatMessage } from "./sidebar/team-chat";
import { SIDEBAR_STORAGE_KEY, useResizablePane } from "./sidebar/resizable";
import {
  DEFAULT_VIEW,
  layoutForView,
  type ViewVisibility,
} from "./sidebar/view-controls";
import { EditorContextMenu } from "./editor/editor-context-menu";
import { NewFileDialog } from "./dialogs/new-file-dialog";
import { RenameFileDialog } from "./dialogs/rename-file-dialog";
import { DeleteFileDialog } from "./dialogs/delete-file-dialog";
import { PdfPane } from "./pdf-pane";
import { Composer } from "./composer/composer";
import { useChat } from "./composer/use-chat";
import {
  acceptDiff,
  type DiffAcceptContext,
  type DiffPart,
} from "./composer/diff-accept";
import { DiffWidget } from "./composer/diff-widget";
import { structuredPatch } from "@spektrum/shared/ai/diff";
import {
  EDIT_SELECTION_PROMPT,
  InlineAiMenu,
  PROOFREAD_PROMPT,
} from "@/editor/inline-ai-menu";
import { MoveToFileDialog } from "./dialogs/move-to-file-dialog";
import { DUPLICATE_PATH_MESSAGE } from "@/lib/document-client";
import type { CommentRow } from "@/lib/comments";
import {
  FIX_PROMPT,
  REVIEW_PROMPT,
  paperReviewStatusMessage,
} from "@spektrum/shared/ai";
import { sha256Hex } from "@spektrum/shared/hash";
import { readTabs, tabsReducer, writeTabs, type TabsState } from "./tabs/tabs";
import { TabStrip } from "./tabs/tab-strip";
import { useAutosave } from "./use-autosave";
import { clearLocalPdf, getLocalPdfBytes } from "@/lib/compile-client";
import { useLocalCompile } from "@/lib/render-client";
import type { MonacoEditorHandle } from "@/editor/monaco-editor";
import type { PdfViewerHandle } from "@/components/pdf/pdf-viewer";
import { PdfChrome, pillState } from "@/components/pdf/pdf-chrome";
import { CompileErrorBanner } from "./compile-error-banner";
import { PdfSearch } from "@/components/pdf/pdf-search";
import { InfoPanel, INFO_TABS, type InfoTab } from "@/components/info-panel/info-panel";
import { Logs } from "@/components/info-panel/logs";
import { ProjectInfo } from "@/components/info-panel/project-info";
import { Versions } from "@/components/info-panel/versions";
import { Comments } from "@/components/info-panel/comments";
import { ShareDialog } from "@/components/info-panel/share-dialog";
import type { SnapshotRow } from "@spektrum/db/snapshots";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@spektrum/ui";
import { fetchSyncTex } from "@/lib/synctex-client";
import { nearestForward } from "@/components/pdf/use-sync-scroll";
import { nearestAnchor } from "@/components/pdf/use-sync-jump";
import { usePdfBackSync } from "@/components/pdf/use-pdf-back-sync";
import { setPdfTextSelection } from "@/components/pdf/pdf-selection-store";
import type { Diagnostic, ProjectStats, SyncTexMap } from "@spektrum/shared";
import {
  IconArrowRight,
  IconClose,
  IconSliders,
  IconTools,
} from "@spektrum/ui/icons";
import { FileDropOverlay } from "@/components/upload/file-drop-overlay";
import { parseOutline } from "@/lib/outline";
import {
  setActiveLatexCompletionProject,
  setLatexCompletionDocuments,
} from "@/editor/latex-completions";
import {
  FormulaPreview,
  mathAtCursor,
  offsetAt,
} from "@/components/editor/formula-preview";

// Monaco is browser-only; the dynamic import (ssr: false) must come from this
// client component, not the RSC page.
const MonacoEditor = dynamic(
  () => import("@/editor/monaco-editor").then((m) => m.MonacoEditor),
  { ssr: false },
);

// The PDF viewer is browser-only (pdfjs canvas); the placeholder shows until
// the first render exists.
const PdfViewer = dynamic(
  () => import("@/components/pdf/pdf-viewer").then((m) => m.PdfViewer),
  { ssr: false },
);

const CHAT_MIN_HEIGHT = 160;
const CHAT_MAX_VIEWPORT_FRACTION = 0.8;

/** Prism's cleaner "new chat" glyph: a speech bubble with a plus. */
function NewChatIcon() {
  return (
    <svg
      fill="currentColor"
      width={14}
      height={14}
      viewBox="0 0 16 16"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <g transform="scale(0.8)">
        <path d="M16.835 9.99967C16.8348 6.49037 13.8111 3.5817 10 3.5817C6.18893 3.5817 3.16523 6.49037 3.16504 9.99967C3.16504 11.4535 3.67943 12.7965 4.55273 13.8766C4.67524 14.0281 4.72534 14.2262 4.68945 14.4176C4.59391 14.9254 4.45927 15.4197 4.30469 15.904C4.93198 15.8203 5.5368 15.6959 6.12793 15.528L6.25391 15.5055C6.38088 15.4949 6.5091 15.5208 6.62305 15.5817C7.61731 16.1135 8.76917 16.4186 10 16.4186C13.8112 16.4186 16.835 13.5091 16.835 9.99967ZM18.165 9.99967C18.165 14.3143 14.4731 17.7487 10 17.7487C8.64395 17.7487 7.36288 17.4332 6.23438 16.8757C5.31485 17.118 4.36919 17.2694 3.37402 17.3307C3.14827 17.3446 2.93067 17.2426 2.79688 17.0602C2.66303 16.8778 2.63177 16.6396 2.71289 16.4284L2.91992 15.863C3.08238 15.3953 3.21908 14.9297 3.32227 14.4606C2.38719 13.2019 1.83496 11.6626 1.83496 9.99967C1.83515 5.68524 5.52703 2.25162 10 2.25162C14.473 2.25162 18.1649 5.68524 18.165 9.99967Z" />
        <path d="M10 6.33498C10.3672 6.33502 10.665 6.63277 10.665 7.00002V9.33498L13 9.34865L13.1338 9.36232C13.4368 9.42427 13.665 9.69235 13.665 10.0137C13.665 10.335 13.4368 10.6031 13.1338 10.6651L13 10.6787L10.665 10.6651V13C10.665 13.3672 10.3672 13.665 10 13.6651C9.63278 13.6651 9.33505 13.3672 9.33496 13V10.6651L7 10.6787C6.63278 10.6787 6.33505 10.3809 6.33496 10.0137C6.33505 9.64649 6.63278 9.34865 7 9.34865L9.33496 9.33498V7.00002C9.33496 6.63275 9.63273 6.33498 10 6.33498Z" />
      </g>
    </svg>
  );
}

export interface EditorClientProps {
  project: { id: string; name: string };
  /** All projects owned by this user, for the sidebar project switcher. */
  projects: Array<{ id: string; name: string }>;
  /** Full records: room eligibility needs blobKey and content, not just kind. */
  documents: DocumentRecord[];
  initialDocument: DocumentRecord | null;
  /** The project's main file path (for the compile request). */
  mainFilePath?: string;
  /** The latest render at page load (for the status pill and isCurrent). */
  initialRender?: {
    isCurrent: boolean;
    status: string;
    revision: string;
    pdfUrl: string | null;
    lastOkRevision: string | null;
    mainFile: string | null;
    durationMs: number;
    diagnostics: Diagnostic[];
    stats: ProjectStats | null;
  } | null;
  /** Guests have a display name but no account email. */
  user: { name: string; email?: string };
  /** Owner-only sharing management, from the project role at page load. */
  canManage?: boolean;
  /** Owner/member principal may see the Invite button (decision 23). */
  canInvite?: boolean;
  /** @deprecated Presence is awareness-only; this RSC placeholder is ignored. */
  participants?: Array<{ name: string; colour: string }>;
  /** Project is link-shared or has at least one member row (RSC-computed). */
  collabEnabled: boolean;
  /** Resolved project role; `viewer` is read-only even inside a room. */
  role: ProjectRole;
  /** True for a viewer principal, passed down by the RSC. */
  readOnly: boolean;
  aiEnabled: boolean;
  /** Team chat exists only when the project has >= 2 registered contributors. */
  teamChatEnabled?: boolean;
  /** Owner/member only; link guests never get a composer. */
  canPostTeamChat?: boolean;
}

function byPath(a: DocumentSummary, b: DocumentSummary): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

export function EditorClient({
  project,
  projects,
  documents,
  initialDocument,
  mainFilePath = "",
  initialRender = null,
  user,
  canManage = false,
  canInvite = false,
  collabEnabled,
  role,
  readOnly,
  aiEnabled,
  teamChatEnabled = false,
  canPostTeamChat = false,
}: EditorClientProps): ReactElement {
  const rootRef = useRef<HTMLDivElement>(null);
  const { onPointerDown, dragging } = useResizablePane({
    storageKey: SIDEBAR_STORAGE_KEY,
    cssVar: "--sidebar-width",
    initial: 442,
    min: 240,
    max: 480,
    rootRef,
  });
  // The preview pane measures from the right edge, minus the grid's pr-4.
  const { onPointerDown: onPreviewPointerDown, dragging: previewDragging } =
    useResizablePane({
      storageKey: "spektrum_editor_preview_pane_v1",
      cssVar: "--right-pane-width",
      initial: 677,
      min: 360,
      max: 1400,
      rootRef,
      fromRight: true,
      edgeOffset: 16,
    });
  const { preferences } = usePreferences();
  const router = useRouter();
  // Resolve "system" against the theme the pre-paint script actually applied
  // (the html class), and follow live theme changes.
  const [isDark, setIsDark] = useState(
    () => typeof document !== "undefined" && document.documentElement.classList.contains("dark"),
  );
  useEffect(() => {
    const el = document.documentElement;
    const sync = () => setIsDark(el.classList.contains("dark"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(el, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  const [activeSection, setActiveSection] = useState<"files" | "chats">("files");
  const [view, setView] = useState<ViewVisibility>(DEFAULT_VIEW);
  const layout = layoutForView(view);
  const [docs, setDocs] = useState<DocumentRecord[]>(documents);
  const [buffer, setBuffer] = useState(initialDocument?.content ?? "");
  const outline = useMemo(() => parseOutline(buffer), [buffer]);
  const [baseline, setBaseline] = useState(initialDocument?.updatedAt ?? "");
  const [loadedId, setLoadedId] = useState(initialDocument?.id ?? null);
  // The path whose content was last applied to the editor model (Task 14 owns
  // tab state; this is the buffer cache's key).
  const [loadedPath, setLoadedPath] = useState<string | null>(
    initialDocument?.path ?? null,
  );
  const [saveNote, setSaveNote] = useState<"saving" | "error" | null>(null);
  const [selection, setSelection] = useState<{
    path: string;
    startLine: number;
    endLine: number;
  } | null>(null);
  // The composer chip is sticky across a caret click; the inline menu needs
  // the live range instead, because a collapsed caret means "whole file".
  // The ref keeps event handlers from acting on a stale selection.
  const [liveSelection, setLiveSelection] = useState<typeof selection>(null);
  const liveSelectionRef = useRef(liveSelection);
  liveSelectionRef.current = liveSelection;
  // The Monaco content widget hands us its DOM node; the React menu is
  // portalled into it so the overlay follows the cursor across Yjs rebinds.
  const [inlineAnchorNode, setInlineAnchorNode] = useState<HTMLElement | null>(null);
  const [inlineMenuOpen, setInlineMenuOpen] = useState(false);
  const [inlinePrompt, setInlinePrompt] = useState("");
  const inlineInputRef = useRef<HTMLTextAreaElement>(null);
  const [moveToOpen, setMoveToOpen] = useState(false);
  const [comments, setComments] = useState<CommentRow[]>([]);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editorRef = useRef<MonacoEditorHandle>(null);
  const baselineRef = useRef(baseline);
  baselineRef.current = baseline;
  const bufferRef = useRef(buffer);
  bufferRef.current = buffer;
  const loadedPathRef = useRef(loadedPath);
  loadedPathRef.current = loadedPath;
  const docsRef = useRef(docs);
  docsRef.current = docs;
  // Completions read the current project's labels/macros from a stable
  // module-level source (the Monaco provider outlives individual mounts).
  useEffect(() => {
    setActiveLatexCompletionProject(project.id);
    setLatexCompletionDocuments(
      project.id,
      docs.map((doc) => ({ path: doc.path, content: doc.content ?? null })),
    );
  }, [docs, project.id]);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [uploadNote, setUploadNote] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  // The chat panel keeps its automatic height until the user drags its top
  // edge; after that an explicit pixel height wins.
  const [chatHeight, setChatHeight] = useState<number | null>(null);
  const [chatPoppedOut, setChatPoppedOut] = useState(false);
  const [currentOverride, setCurrentOverride] = useState<string | null>(null);
  const [compileNotice, setCompileNotice] = useState<string | null>(null);
  // A 4404 terminal close is a live role downgrade. Stay read-only until the
  // refreshed RSC confirms the new role (or an explicit editor promotion).
  const [collabDowngraded, setCollabDowngraded] = useState(false);
  const chatSlotRef = useRef<HTMLDivElement>(null);
  const chatDrag = useRef<{ startY: number; startHeight: number } | null>(null);

  useEffect(() => {
    if (!uploadNote) return;
    const timer = setTimeout(() => setUploadNote(null), 4000);
    return () => clearTimeout(timer);
  }, [uploadNote]);

  useEffect(() => {
    const move = (event: PointerEvent) => {
      if (!chatDrag.current) return;
      const next =
        chatDrag.current.startHeight - (event.clientY - chatDrag.current.startY);
      const max = Math.max(
        CHAT_MIN_HEIGHT,
        Math.round(window.innerHeight * CHAT_MAX_VIEWPORT_FRACTION),
      );
      setChatHeight(Math.min(max, Math.max(CHAT_MIN_HEIGHT, next)));
    };
    const stop = () => {
      if (!chatDrag.current) return;
      chatDrag.current = null;
      document.body.style.userSelect = "";
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      document.body.style.userSelect = "";
    };
  }, []);
  const [renameTarget, setRenameTarget] = useState<DocumentSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DocumentSummary | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  const [tabs, dispatch] = useReducer(tabsReducer, null, (): TabsState => {
    // SSR-safe: the first render is identical on server and client (the RSC
    // props alone). The URL and localStorage boot runs in the effect below.
    const initialPath = initialDocument?.path;
    return initialPath
      ? { open: [initialPath], active: initialPath }
      : { open: [], active: null };
  });

  // Post-mount boot (client-only): stored tabs, `?p=`, then the document sync.
  // The whole stored list is restored — an RSC refresh can remount this
  // island, and only the active path would otherwise survive.
  const booted = useRef(false);
  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    const known = documents.map((d) => d.path);
    const stored = readTabs(project.id);
    const synced = tabsReducer(stored, { type: "sync", paths: known });
    const wanted = new URL(window.location.href).searchParams.get("p");
    const toOpen = wanted && known.includes(wanted) ? wanted : synced.active;
    for (const path of synced.open) {
      if (path !== toOpen) dispatch({ type: "open", path });
    }
    if (toOpen) {
      dispatch({ type: "open", path: toOpen });
    } else if (initialDocument) {
      dispatch({ type: "open", path: initialDocument.path });
    }
  }, []);

  const activePath = tabs.active;
  const activeDoc = docs.find((d) => d.path === activePath) ?? null;
  // Decision 21: gate on the full active record (blobKey and content), never
  // on DocumentSummary.kind alone — an inline .tex and a blob-backed .tex
  // share the same kind. A room-backed document uses Yjs; solo projects and
  // binary previews keep the legacy autosave path unchanged.
  const collabMode =
    collabEnabled && activeDoc && canUseRoom(activeDoc) ? "collab" : "legacy";
  const collabReadOnly = readOnly || role === "viewer" || collabDowngraded;
  useEffect(() => {
    // The refresh triggered below has landed: its RSC role is authoritative.
    if (readOnly || role === "viewer") setCollabDowngraded(false);
  }, [readOnly, role]);
  const collab = useCollabDocument({
    projectId: project.id,
    documentId: collabMode === "collab" ? (activeDoc?.id ?? "") : "",
    enabled: collabMode === "collab",
    readOnly: collabReadOnly,
    user: { name: user.name },
    onClose: (event) => {
      if (event.code !== 4404) return;
      setCollabDowngraded(true);
      router.refresh();
    },
  });
  // "Here now" is live presence only. Falling back to the RSC participant list
  // would show invited people who are not on the page whenever awareness is
  // empty (e.g. before the first sync frame or during a reconnect).
  const liveParticipants = useAwarenessParticipants(collab.awareness);
  const visibleParticipants = liveParticipants;
  // Binary documents have no editor buffer: PDFs go to the canvas viewer and
  // images to an <img>, instead of Monaco showing an empty document.
  const preview =
    activeDoc?.kind === "img"
      ? {
          doc: activeDoc,
          url: `/api/projects/${project.id}/documents/${activeDoc.id}/download`,
          pdf: activeDoc.path.toLowerCase().endsWith(".pdf"),
        }
      : null;
  const activePathRef = useRef(activePath);
  activePathRef.current = activePath;

  // The RSC refresh (after a tab switch or a mutation) hands back the freshly
  // loaded document; adopt its content/baseline once it is the active path.
  // A late refresh for a tab the user has already left must NOT clobber the
  // newly active document: that was a real buffer/baseline corruption race
  // (and the source of a timing-flaky test).
  useEffect(() => {
    if (!initialDocument) return;
    if (initialDocument.path !== activePathRef.current) return;
    if (initialDocument.id !== loadedId) {
      setLoadedId(initialDocument.id);
      if (collabMode !== "collab") {
        setBuffer(initialDocument.content ?? "");
      }
      setBaseline(initialDocument.updatedAt);
    }
  }, [initialDocument, loadedId, collabMode]);

  // Load the content of the active document. The RSC only ships the initial
  // document; switching tabs fetches the rest (spec §11.0: the DB is the
  // source of truth, the browser buffer is a cache). `loadedPath` tracks which
  // document the editor model currently holds — the RSC initial doc is a
  // starting value only; a later switch overwrites the buffer, so the guard
  // must compare paths, not the RSC record.
  useEffect(() => {
    if (!activePath || activePath === loadedPath) return;
    // Binary documents are rendered by their preview; there is no text buffer
    // to load (and fetching one would leave Monaco holding the old file).
    if (activeDoc?.kind === "img") return;
    let cancelled = false;
    // Snapshot the model's value when the fetch starts: if the user types
    // before it resolves, the fetched (older) content must not clobber the
    // newer local buffer.
    const valueAtStart = editorRef.current?.getValue() ?? "";
    getDocumentRequest(project.id, activePath)
      .then((doc) => {
        if (cancelled) return;
        // Keep the authoritative full record for room eligibility: a tab's
        // summary cannot distinguish an inline .tex from a blob-backed one.
        setDocs((prev) => prev.map((d) => (d.path === activePath ? doc : d)));
        if (collabMode === "collab") {
          // Y.Text is the only text writer in a room. Advancing the baseline
          // and loadedPath unlocks the editor, but the fetched DB content is
          // deliberately NOT applied: the binding supplies Y.Text's text, and
          // `editedSince` cannot see peer edits that landed during the GET.
          setBaseline(doc.updatedAt);
          setLoadedId(doc.id);
          setLoadedPath(activePath);
          return;
        }
        const editedSince = (editorRef.current?.getValue() ?? "") !== valueAtStart;
        if (!editedSince) {
          setBuffer(doc.content ?? "");
          setBaseline(doc.updatedAt);
          setLoadedId(doc.id);
          setLoadedPath(activePath);
          // The Monaco model swap already created the (empty) model for this
          // path synchronously; the fetch resolves after it, so setValue hits
          // the right model. `applyExternal` suppresses the onChange round-trip.
          applyExternal(doc.content ?? "");
        } else {
          // The user typed while the fetch was in flight; the baseline still
          // advances so the next save targets the right revision.
          setBaseline(doc.updatedAt);
          setLoadedId(doc.id);
          setLoadedPath(activePath);
        }
      })
      .catch(() => {
        // A missing document leaves the empty buffer; the next edit surfaces
        // the error through the save path.
      });
    return () => {
      cancelled = true;
    };
  }, [activePath, loadedPath, project.id, activeDoc?.kind, collabMode]);

  const flashSaveNote = useCallback((kind: "saving" | "error") => {
    setSaveNote(kind);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setSaveNote(null), 5000);
  }, []);

  const autosave = useAutosave({
    projectId: project.id,
    // The document id is always real: a room disables the legacy path through
    // `enabled`, which also covers blur/unload flushes. Solo projects are
    // byte-for-byte unchanged.
    documentId: preview ? "" : activeDoc?.id ?? "",
    enabled: collabMode !== "collab",
    // The editor is the source of truth for the live buffer; React state lags
    // a render behind it, and an unload-flush cannot afford that lag.
    getValue: () => editorRef.current?.getValue() ?? bufferRef.current,
    getBaseline: () => baselineRef.current,
    onSaved: (result: SaveResult) => {
      setBaseline(result.updatedAt);
      setSaveNote(null);
      setDirty(false);
      if (preferences.realtimeCompilation) void compile();
    },
    onConflict: (current) => {
      // Rooms never issue a legacy PATCH, so a 409 cannot originate here. The
      // guard is explicit: DB text must not replace Y.Text in any code path.
      if (collabMode === "collab") return;
      // §11.0: last write wins per document, but the losing tab reloads the
      // document (and keeps the cursor).
      const position = editorRef.current?.getPosition();
      setBuffer(current.content ?? "");
      setBaseline(current.updatedAt);
      setDirty(false);
      if (editorRef.current) {
        editorRef.current.setValue(current.content ?? "");
        if (position) editorRef.current.setPosition(position);
      }
    },
    onError: () => flashSaveNote("error"),
  });

  // Collab rooms never go through a legacy PATCH, including the unload and
  // navigation flushes; their text lives in Y.Text and is projected by the
  // server. `useAutosave`'s own unload listeners are disabled by `enabled`.
  const flushLegacy = useCallback(
    () => (collabMode === "collab" ? Promise.resolve() : autosave.flush()),
    [autosave, collabMode],
  );

  const { status: renderStatus, start: startLocalCompile } = useLocalCompile(
    project.id,
  );
  const pdfPageRef = useRef<PdfViewerHandle | null>(null);
  // Keep the last successful URL: a `status: running|error` frame must not
  // unmount the pane (spec §11.2 partial renders).
  const [pdfUrl, setPdfUrl] = useState<string | null>(
    initialRender?.pdfUrl ?? null,
  );
  // The revision whose bytes/URL are on screen. Local PDF bytes are only
  // passed to the chrome when they belong to this exact project + revision.
  const [pdfRevision, setPdfRevision] = useState<string | null>(
    initialRender?.lastOkRevision ?? null,
  );
  // Server-side history view of the latest render. Local events drive the
  // pill immediately; /render/latest is read after a commit so metadata that
  // only the server knows (isCurrent, last ok revision) stays accurate.
  const [liveRender, setLiveRender] = useState(initialRender);
  useEffect(() => setLiveRender(initialRender), [initialRender]);
  useEffect(() => {
    if (renderStatus?.event === "result") {
      setPdfUrl(renderStatus.pdfUrl);
      setPdfRevision(renderStatus.revision);
    }
  }, [renderStatus]);

  // Switching projects (or unmounting) must not leave the previous project's
  // local PDF displayed or offered as a download. Read the incoming props from
  // a ref so this effect depends only on the project id.
  const initialRenderRef = useRef(initialRender);
  initialRenderRef.current = initialRender;
  useEffect(() => {
    const incoming = initialRenderRef.current;
    setPdfUrl(incoming?.pdfUrl ?? null);
    setPdfRevision(incoming?.lastOkRevision ?? null);
    return () => clearLocalPdf(project.id);
  }, [project.id]);

  const refreshRender = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${project.id}/render/latest`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const body = (await res.json()) as { render: typeof liveRender };
      setLiveRender(body.render);
    } catch {
      // Keep the last known render; the next local event will retry.
    }
  }, [project.id]);

  useEffect(() => {
    if (renderStatus) void refreshRender();
  }, [renderStatus, refreshRender]);
  const [zoom, setZoom] = useState(100);
  const [page, setPage] = useState(1);
  const [numPages, setNumPages] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [panel, setPanel] = useState<InfoTab | null>(null);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [threads, setThreads] = useState<ChatThreadSummary[]>([]);
  const [teamMessages, setTeamMessages] = useState<TeamChatMessage[]>([]);
  const [teamBusy, setTeamBusy] = useState(false);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  // Set while leaving the project: a late chat stream event must not navigate
  // us back into the project we just left.
  const navigatingAway = useRef(false);

  const refreshThreads = useCallback(async () => {
    const response = await fetch(`/api/projects/${project.id}/threads`);
    if (!response.ok) return;
    const body = (await response.json()) as { threads?: ChatThreadSummary[] };
    setThreads(Array.isArray(body.threads) ? body.threads : []);
  }, [project.id]);

  useEffect(() => {
    void refreshThreads();
  }, [refreshThreads]);

  // Contributor chat is polled while the shell is mounted (cheap GET, no
  // realtime vendor). A 403 hides the section: the RSC may be stale after a
  // member was removed or the project fell back to a single contributor.
  const refreshTeamMessages = useCallback(async () => {
    const response = await fetch(`/api/projects/${project.id}/messages`);
    if (!response.ok) return;
    const body = (await response.json()) as { messages?: TeamChatMessage[] };
    setTeamMessages(Array.isArray(body.messages) ? body.messages : []);
  }, [project.id]);

  useEffect(() => {
    if (!teamChatEnabled) return;
    void refreshTeamMessages();
    const timer = setInterval(() => void refreshTeamMessages(), 15_000);
    return () => clearInterval(timer);
  }, [teamChatEnabled, refreshTeamMessages]);

  const sendTeamMessage = async (body: string): Promise<void> => {
    if (!body.trim()) return;
    setTeamBusy(true);
    try {
      const response = await fetch(`/api/projects/${project.id}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body }),
      });
      if (response.ok) await refreshTeamMessages();
    } finally {
      setTeamBusy(false);
    }
  };

  const chat = useChat({
    projectId: project.id,
    onDiff: (part) => {
      setPanel(null);
      setReviewingId(part.id);
    },
    onTitle: () => void refreshThreads(),
    onThreadChange: (id) => {
      if (navigatingAway.current) return;
      setActiveThreadId(id);
      if (id) router.replace(`/u/${project.id}?thread=${id}`, { scroll: false });
      void refreshThreads();
    },
  });
  const openTabs = docs.map((doc) => doc.path);

  const selectThread = (thread: ChatThreadSummary) => {
    void chat.loadThread(thread.id);
  };

  const newChat = () => {
    chat.reset();
    // Drop any custom panel height: the empty state needs its own comfortable
    // size, otherwise the "Ready when you are!" block clips into the header.
    setChatHeight(null);
    router.replace(`/u/${project.id}`, { scroll: false });
  };

  /** The tab strip's chat button reopens a closed panel, or starts a new chat
      when the panel is already visible. */
  const openChat = () => {
    setActiveSection("chats");
    if (!view.assistant) {
      setView((current) => ({ ...current, assistant: true }));
    } else {
      newChat();
    }
  };

  const leaveProject = async (href: string): Promise<void> => {
    navigatingAway.current = true;
    chat.stop();
    // Neither the autosave debounce nor the chat stream may outlive this page.
    await flushLegacy();
    router.push(href);
  };

  const switchProject = (id: string): void => {
    if (id === project.id) return;
    void leaveProject(`/u/${id}`);
  };

  const renameThread = async (thread: ChatThreadSummary, title: string) => {
    const response = await fetch(
      `/api/projects/${project.id}/threads/${thread.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title }),
      },
    );
    if (response.ok) await refreshThreads();
  };

  const deleteThread = async (thread: ChatThreadSummary) => {
    const response = await fetch(
      `/api/projects/${project.id}/threads/${thread.id}`,
      { method: "DELETE" },
    );
    if (!response.ok) return;
    if (activeThreadId === thread.id) {
      chat.reset();
      router.replace(`/u/${project.id}`, { scroll: false });
    }
    await refreshThreads();
  };

  const regenerateThread = async (thread: ChatThreadSummary) => {
    const response = await fetch(
      `/api/projects/${project.id}/threads/${thread.id}/title/regenerate`,
      { method: "POST" },
    );
    if (response.ok) await refreshThreads();
  };
  const [shareOpen, setShareOpen] = useState(false);
  const [pdfQuery, setPdfQuery] = useState("");
  const [log, setLog] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [revision, setRevision] = useState(initialRender?.revision ?? "");
  const [lastOk, setLastOk] = useState(
    initialRender?.lastOkRevision ?? "",
  );
  const [syncSnapshot, setSyncSnapshot] = useState<{
    map: SyncTexMap;
    documents: Array<{ path: string; content: string | null }>;
  } | null>(null);
  // Text fallback annotations are captured with the map, not read from the
  // live buffer later, so they always describe the map's own revision.
  const syncMap = syncSnapshot?.map ?? null;
  const cursorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const status = renderStatus;
    if (status && "revision" in status) {
      setRevision(status.revision);
      // A locally accepted compile is the revision the pill must be judged
      // against: no server job will publish a different one later.
      setCurrentOverride(status.revision);
    }
  }, [renderStatus]);

  useEffect(() => {
    const mapRevision = lastOk || revision;
    if (!mapRevision) return;
    let cancelled = false;
    void fetchSyncTex(project.id, mapRevision).then((map) => {
      if (!cancelled) {
        setSyncSnapshot(
          map
            ? {
                map,
                documents: docsRef.current.map((doc) => ({
                  path: doc.path,
                  content: doc.content,
                })),
              }
            : null,
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [project.id, revision, lastOk]);

  // SyncTeX forward search: put the preview on the place the cursor is in.
  const revealPdfLine = useCallback(
    (line: number) => {
      if (!syncMap || !activePath) return;
      const entry = nearestForward(syncMap.forward[activePath], line);
      if (!entry) return;
      pdfPageRef.current?.scrollTo(entry.page, entry.x, entry.y);
      const geometry = pdfPageRef.current?.getPageGeometry(entry.page);
      if (geometry) {
        pdfPageRef.current?.revealLineRect(entry.page, {
          x: entry.x * geometry.width,
          y: entry.y * geometry.height,
          width: geometry.width * 0.6,
          height: 14,
        });
      }
    },
    [syncMap, activePath],
  );

  // The editor follows along as you move the cursor…
  const cursorLine = useRef(1);
  const onCursor = useCallback(
    (line: number) => {
      cursorLine.current = line;
      if (cursorTimer.current) clearTimeout(cursorTimer.current);
      cursorTimer.current = setTimeout(() => revealPdfLine(line), 120);
    },
    [revealPdfLine],
  );

  // Floating formula preview: recompute after a short debounce on cursor
  // moves. A reconnecting room is still rebinding Y.Text into Monaco, so a
  // formula read mid-rebind would be stale and must not be shown.
  const [formula, setFormula] = useState<{
    source: string;
    displayMode: boolean;
  } | null>(null);
  const [formulaDismissed, setFormulaDismissed] = useState(false);
  const formulaTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onFormulaCursor = useCallback(
    (position: { lineNumber: number; column: number }) => {
      setFormulaDismissed(false);
      if (formulaTimer.current) clearTimeout(formulaTimer.current);
      if (collabMode === "collab" && collab.status !== "connected") {
        setFormula(null);
        return;
      }
      // Programmatic swaps (a Yjs rebind or a document load) move the caret
      // with no user intent; never open a card for the previous file's math.
      if (activePathRef.current !== loadedPathRef.current) return;
      formulaTimer.current = setTimeout(() => {
        // A remote Y.Text edit can land during the debounce without a cursor
        // event; read the live value (and recompute the offset) at fire time.
        const text = editorRef.current?.getValue() ?? bufferRef.current;
        const math = mathAtCursor(
          text,
          offsetAt(text, position.lineNumber, position.column),
        );
        setFormula(
          math
            ? { source: math.source, displayMode: math.displayMode }
            : null,
        );
      }, 120);
    },
    [collabMode, collab.status],
  );
  useEffect(
    () => () => {
      if (formulaTimer.current) clearTimeout(formulaTimer.current);
    },
    [],
  );
  useEffect(() => {
    // A timer scheduled for the previous document must not repaint its math.
    if (formulaTimer.current) clearTimeout(formulaTimer.current);
    setFormula(null);
    setFormulaDismissed(false);
  }, [activePath]);

  const [latestDiagnostics, setLatestDiagnostics] = useState<Diagnostic[]>(
    liveRender?.diagnostics ?? [],
  );
  useEffect(() => {
    const status = renderStatus;
    if (!status) return;
    if (status.event === "status" && status.state === "error") {
      // A local failure never reaches `pdf_renders`, so its diagnostics and
      // raw log arrive on the event itself rather than from /render/latest.
      if (status.diagnostics) setLatestDiagnostics(status.diagnostics);
      if (status.log !== undefined) setLog(status.log);
      if (status.message) setCompileNotice(status.message);
    }
    if (status.event === "result") setLatestDiagnostics(status.diagnostics);
  }, [renderStatus]);
  const diagnostics =
    renderStatus?.event === "result"
      ? renderStatus.diagnostics
      : latestDiagnostics;

  // A failed compile must be visible where you are looking. The pill alone
  // changes "Compiled" → "Failed" while the previous PDF stays on screen, and
  // the log text lives behind Tools → Logs, so the failure read as a stale PDF.
  const failed = renderStatus
    ? pillState({
        render: renderStatus,
        isCurrent: liveRender?.isCurrent ?? false,
        dirty: false,
        currentRevision: currentOverride ?? liveRender?.revision ?? null,
      }) === "failed"
    : liveRender?.status === "error";
  const errorDiagnostic = failed
    ? (diagnostics.find((d) => d.severity === "error") ?? diagnostics[0] ?? null)
    : null;
  useEffect(() => {
    if (renderStatus?.event === "result")
      setLastOk(renderStatus.revision);
  }, [renderStatus]);
  const stats =
    renderStatus?.event === "result"
      ? renderStatus.stats
      : (liveRender?.stats ?? null);
  const [snapshotRows, setSnapshotRows] = useState<SnapshotRow[]>([]);

  useEffect(() => {
    if (panel !== "Versions") return;
    let cancelled = false;
    void fetch(`/api/projects/${project.id}/snapshots`)
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        const body = (await res.json()) as { snapshots?: SnapshotRow[] };
        if (!cancelled) setSnapshotRows(body.snapshots ?? []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [panel, project.id]);

  const restoreBatch = useCallback(
    (batchId: string) => {
      const row = snapshotRows.find((entry) => entry.batchId === batchId);
      if (!row) return;
      void fetch(
        `/api/projects/${project.id}/snapshots/${row.id}/restore`,
        { method: "POST" },
      )
        .then((res) => {
          if (res.ok) window.location.reload();
        })
        .catch(() => undefined);
    },
    [project.id, router, snapshotRows],
  );

  useEffect(() => {
    if (panel !== "Logs" || !revision) return;
    let cancelled = false;
    void fetch(`/api/projects/${project.id}/render/${revision}/log`)
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        const body = (await res.json()) as { log?: string };
        if (!cancelled) setLog(body.log ?? null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [panel, project.id, revision]);

  const refreshComments = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${project.id}/comments`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const body = (await res.json()) as { comments?: CommentRow[] };
      setComments(Array.isArray(body.comments) ? body.comments : []);
    } catch {
      // Keep the last known comments; the next panel open retries.
    }
  }, [project.id]);

  useEffect(() => {
    if (panel === "Comments") void refreshComments();
  }, [panel, refreshComments]);

  // Cmd/Ctrl+F opens the PDF search pill (only when a PDF is showing).
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const compile = useCallback(async () => {
    if (!mainFilePath) return;
    setCompileNotice(null);
    // The hook owns the whole local pipeline: accept the revision, run WASM,
    // upload artefacts and commit. The status pill follows its events.
    await startLocalCompile(mainFilePath);
  }, [mainFilePath, startLocalCompile]);

  // A room has no save callback to compile from. Both local keystrokes and
  // remote Y.Text deltas reach onBufferChange, so they share this debounce.
  const collabCompileTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleCollabCompile = useCallback(() => {
    if (collabMode !== "collab" || !preferences.realtimeCompilation) return;
    if (collabCompileTimer.current) clearTimeout(collabCompileTimer.current);
    collabCompileTimer.current = setTimeout(() => {
      collabCompileTimer.current = null;
      void compile();
    }, 400);
  }, [collabMode, preferences.realtimeCompilation, compile]);

  useEffect(
    () => () => {
      if (collabCompileTimer.current) clearTimeout(collabCompileTimer.current);
    },
    [],
  );

  // Project open: compile when the persisted render is not the current revision.
  const mountCompiled = useRef(false);
  useEffect(() => {
    if (mountCompiled.current) return;
    if (initialRender && initialRender.isCurrent) return;
    mountCompiled.current = true;
    void compile();
  }, [compile, initialRender]);

  // A conflict event is for the tab that did not save: reload that document
  // and keep the cursor (spec §11.0). A dirty buffer is never clobbered.
  useEffect(() => {
    const status = renderStatus;
    if (!status || status.event !== "conflict") return;
    if (status.documentId !== activeDoc?.id) return;
    if (dirty) return;
    void getDocumentRequest(project.id, activePath ?? "")
      .then((doc) => {
        setDocs((prev) => prev.map((d) => (d.path === activePath ? doc : d)));
        setBaseline(doc.updatedAt);
        if (collabMode === "collab") {
          // Same rule as the load effect: the DB snapshot can be stale, and
          // MonacoBinding would feed it straight back into Y.Text.
          return;
        }
        setBuffer(doc.content ?? "");
        editorRef.current?.loadValue(doc.content ?? "");
      })
      .catch(() => undefined);
  }, [renderStatus, activeDoc?.id, activePath, project.id, collabMode]);

  // Ctrl+K opens the anchored inline prompt — never a new chat. The
  // conversation and any in-flight stream are left exactly as they are.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        // Monaco's standalone keybinding service stops propagation of the
        // Ctrl+K chord prefix on the editor container; capture it on window
        // before that happens, and keep it from reaching the editor.
        e.stopPropagation();
        if (!view.assistant) setView((current) => ({ ...current, assistant: true }));
        if (inlineMenuOpen) {
          const input = inlineInputRef.current;
          if (input) {
            input.focus();
            input.select();
          }
        } else {
          setInlineMenuOpen(true);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [view.assistant, inlineMenuOpen]);

  // Cmd/Ctrl+S forces a save.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void flushLegacy().then(() => compile());
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [flushLegacy, compile]);

  const onBufferChange = useCallback(
    (value: string) => {
      setBuffer(value);
      if (collabMode === "collab") {
        // Remote Y.Text changes arrive through MonacoBinding's model edit and
        // land here too. Neither direction may schedule a legacy PATCH.
        scheduleCollabCompile();
        return;
      }
      setDirty(true);
      autosave.schedule();
    },
    [autosave, collabMode, scheduleCollabCompile],
  );

  // Boot order (plan Task 14 Step 4): read storage → drop paths that are no
  // longer in the tree → ?p= wins → else the stored active → else the initial
  // document. The initialiser runs once; later changes flow through dispatch.

  // Persist on every state change and keep the URL in sync without a refetch.
  useEffect(() => {
    writeTabs(project.id, tabs);
    const url = new URL(window.location.href);
    if (tabs.active) {
      url.searchParams.set("p", tabs.active);
    } else {
      url.searchParams.delete("p");
    }
    window.history.replaceState(null, "", url);
  }, [tabs, project.id]);

  const paths = docs.map((d) => d.path);
  const tabDocs = tabs.open
    .map((path) => docs.find((d) => d.path === path))
    .filter((d): d is DocumentRecord => Boolean(d));

  // Replace the editor's content without re-triggering autosave (used when a
  // document is loaded or a conflict is resolved).
  const applyExternal = useCallback((content: string) => {
    editorRef.current?.loadValue(content);
  }, []);

  const openDocument = useCallback(
    async (path: string) => {
      if (path === tabs.active) return;
      // The URL updates immediately (optimistic); the dispatch that swaps the
      // Monaco model waits for the flush so the pending buffer is never lost.
      const url = new URL(window.location.href);
      url.searchParams.set("p", path);
      window.history.replaceState(null, "", url);
      // A binary preview has no text buffer to flush; running autosave here
      // would target the preview's document id with the previous buffer.
      if (activeDoc?.kind !== "img") await flushLegacy();
      dispatch({ type: "open", path });
    },
    [flushLegacy, tabs.active, activeDoc?.kind],
  );

  // PDF text selection → source highlight (Plan 3). Geometry from the text
  // layer is resolved against the backward SyncTeX map; every mapped range is
  // installed in Monaco in one setSelections call.
  usePdfBackSync({
    storeKey: project.id,
    map: syncMap,
    documents: () => syncSnapshot?.documents ?? [],
    onRanges: (ranges) => {
      const paths = [...new Set(ranges.map((range) => range.path))];
      for (const path of paths) {
        const selections = ranges
          .filter((range) => range.path === path)
          .map((range) => ({ startLine: range.line, endLine: range.line + 1 }));
        const reveal = () => editorRef.current?.revealRanges(selections);
        if (path === activePathRef.current) reveal();
        else void openDocument(path).then(reveal);
      }
    },
  });

  // --- Diff review (spec §7.4): one inline Monaco diff at a time. ---------
  const [diffStale, setDiffStale] = useState(false);
  const loadedWaiters = useRef(new Map<string, () => void>());

  useEffect(() => {
    if (!loadedPath) return;
    const resolve = loadedWaiters.current.get(loadedPath);
    if (resolve) {
      loadedWaiters.current.delete(loadedPath);
      resolve();
    }
  }, [loadedPath]);

  const whenPathLoaded = useCallback((path: string) => {
    // Read the live value: a stale closure would wait for a transition that
    // already happened and hang the accept.
    if (loadedPathRef.current === path) return Promise.resolve();
    return new Promise<void>((resolve) => {
      loadedWaiters.current.set(path, resolve);
    });
  }, []);

  const reviewingPart =
    chat.parts.find(
      (part): part is DiffPart =>
        part.type === "diff" && part.id === reviewingId && part.status === "pending",
    ) ??
    [...chat.parts]
      .reverse()
      .find(
        (part): part is DiffPart =>
          part.type === "diff" && part.status === "pending",
      ) ??
    null;

  useEffect(() => {
    if (!reviewingPart || reviewingPart.proposal.path !== activePath) {
      setDiffStale(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      const current = editorRef.current?.getValue() ?? bufferRef.current;
      void sha256Hex(current).then((hash) => {
        if (!cancelled) {
          setDiffStale(hash !== reviewingPart.proposal.originalHash);
        }
      });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [reviewingPart, activePath, buffer]);

  const diffContext = (
    part: DiffPart,
    onCreated?: (doc: { id: string; path: string }) => void,
  ): DiffAcceptContext => {
    // AI hunks on the active room document go into Y.Text; a legacy PATCH
    // there would 409 against the room marker (and could clobber merged text).
    // Creates are a fresh document with no room yet, so they still use the API.
    const collabHunks =
      collabMode === "collab" &&
      part.proposal.kind === "replace" &&
      part.proposal.path === activePathRef.current;
    let createdInContextId: string | null = null;
    // acceptDiff reuses an existing row for a create proposal instead of
    // calling ctx.create. Guard both entry points so a concurrent file can
    // never be overwritten, while still allowing the row we just created.
    const assertCreateTargetFree = (): void => {
      if (part.proposal.kind !== "create") return;
      const existing = docsRef.current.find(
        (doc) => doc.path === part.proposal.path,
      );
      if (existing && existing.id !== createdInContextId) {
        throw new Error(DUPLICATE_PATH_MESSAGE);
      }
    };
    return {
      projectId: project.id,
      activePath: activePathRef.current,
      findDoc: (path) => docsRef.current.find((doc) => doc.path === path),
      currentContent: (path) =>
        path === activePathRef.current
          ? editorRef.current?.getValue() ?? bufferRef.current
          : "",
      baselineFor: () => baselineRef.current,
      openPath: openDocument,
      whenLoaded: whenPathLoaded,
      applyHunks: (path, hunks) => {
        if (collabHunks) collab.applyHunks(hunks);
        else editorRef.current?.applyHunks(path, hunks);
      },
      save: collabHunks
        ? // The Y.Text write above is the persistence; the server projects it
          // into documents.content before the next compile/export.
          async () => ({ updatedAt: baselineRef.current })
        : async (documentId, content, baseUpdatedAt) => {
            assertCreateTargetFree();
            return saveDocumentRequest(
              project.id,
              documentId,
              content,
              baseUpdatedAt,
            );
          },
      create: async (path) => {
        assertCreateTargetFree();
        const doc = await createDocumentRequest(project.id, path);
        createdInContextId = doc.id;
        setDocs((prev) =>
          [...prev.filter((d) => d.path !== doc.path), doc].sort(byPath),
        );
        onCreated?.(doc);
        // Leave the buffer alone: the new file is opened explicitly (the row
        // click), which loads it from the server with the saved content.
        return { id: doc.id, updatedAt: doc.updatedAt };
      },
      remove: async (path) => {
        const doc = docsRef.current.find((d) => d.path === path);
        if (!doc) return;
        await deleteDocumentRequest(project.id, doc.id);
        setDocs((prev) => prev.filter((d) => d.id !== doc.id));
        dispatch({ type: "close", path });
        afterMutation();
      },
      onSaved: (path, content, updatedAt) => {
        // Only the active document's buffer/baseline is authoritative here; a
        // create for a non-active path leaves the editor untouched (the user
        // opens the new file, which loads it from the server).
        if (path !== activePathRef.current) return;
        setBuffer(content);
        setBaseline(updatedAt);
        setDirty(false);
        setLoadedPath(path);
        setSaveNote(null);
        // A room's Monaco model is already current via the Yjs binding;
        // loadValue here would push the same text into Y.Text a second time.
        const editor = editorRef.current;
        if (!collabHunks && editor && editor.getValue() !== content) {
          editor.loadValue(content);
        }
        if (preferences.realtimeCompilation) void compile();
      },
    };
  };

  const acceptPart = async (
    part: DiffPart,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    if (
      collabMode === "collab" &&
      part.proposal.kind === "replace" &&
      part.proposal.path !== activePathRef.current
    ) {
      // Only the active document has a mounted Y.Text. A second hook instance
      // would fight the binding, and a legacy PATCH would 409 against the room
      // marker — so ask the user to open the file instead of silently losing
      // the proposal.
      return {
        ok: false,
        error: "Open the file first before accepting changes in a shared project.",
      };
    }
    try {
      return await acceptDiff(part, diffContext(part));
    } catch (error) {
      // A duplicate-create guard (or a failed PATCH) is a user-facing result,
      // not an unhandled rejection in the diff widget.
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };

  const patchDecision = async (
    part: DiffPart,
    decision: "accepted" | "rejected",
  ): Promise<void> => {
    if (!chat.threadId) return;
    await fetch(
      `/api/projects/${project.id}/threads/${chat.threadId}/messages/${part.messageId}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ diffId: part.id, decision }),
      },
    );
    chat.setDiffStatus(part.id, decision);
  };

  const acceptAll = async (): Promise<void> => {
    const pending = chat.parts.filter(
      (part): part is DiffPart =>
        part.type === "diff" && part.status === "pending",
    );
    for (const part of pending) {
      const result = await acceptPart(part);
      if (result.ok) await patchDecision(part, "accepted");
    }
    setReviewingId(null);
  };
  // --- Inline AI menu actions (design §Goals) -----------------------------
  const closeInlineMenu = () => {
    setInlineAnchorNode(null);
    setInlineMenuOpen(false);
    setInlinePrompt("");
  };

  // Escape dismisses the overlay and hands typing back to Monaco. Capture
  // phase so an in-editor handler cannot swallow it first.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !inlineMenuOpen) return;
      e.preventDefault();
      closeInlineMenu();
      editorRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [inlineMenuOpen, closeInlineMenu]);

  // The prompt is mounted in a portal, so focus it only once both the menu
  // state and its anchored DOM node are in place.
  useEffect(() => {
    if (!inlineMenuOpen || !inlineAnchorNode) return;
    const input = inlineInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [inlineMenuOpen, inlineAnchorNode]);

  // A selection reported just before a model swap still carries the old path.
  // Never apply an inline action to a file the editor no longer shows, and
  // never fall back to the sticky composer chip after the caret collapsed.
  const activeSelection = () => {
    const current = liveSelectionRef.current;
    return current && current.path === activePathRef.current ? current : null;
  };

  const selectedText = (range: { startLine: number; endLine: number }): string => {
    const lines = (editorRef.current?.getValue() ?? bufferRef.current).split("\n");
    return lines.slice(range.startLine - 1, range.endLine).join("\n");
  };

  const sendInline = (prompt: string, displayText: string): void => {
    const target = activeSelection();
    if (!target) {
      closeInlineMenu();
      return;
    }
    closeInlineMenu();
    chat.send(prompt, "Medium", [target.path], displayText, target);
  };

  // A collapsed caret pins the whole active file; a live selection from
  // another file is never used (activeSelection guards that case).
  const sendInlinePrompt = (text: string): void => {
    const target = activeSelection();
    if (target) sendInline(text, text);
    else if (activePathRef.current) {
      chat.send(text, "Medium", [activePathRef.current], text, undefined);
    }
    closeInlineMenu();
  };

  const addComment = async (): Promise<void> => {
    const target = activeSelection();
    if (!target) {
      closeInlineMenu();
      return;
    }
    const quote = selectedText(target);
    // A comment is anchored to text, not merely to a cursor position.
    if (!quote.trim()) return;
    closeInlineMenu();
    try {
      const res = await fetch(`/api/projects/${project.id}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...target, quote, body: "Please review this selection." }),
      });
      if (!res.ok) return;
      setPanel("Comments");
      void refreshComments();
    } catch {
      // The comment stays unsent; the next action can retry.
    }
  };

  const moveSelectionToFile = async (target: string): Promise<void> => {
    const selectedRange = activeSelection();
    if (!selectedRange) {
      closeInlineMenu();
      return;
    }
    // Re-check against the live document list: a stale dialog list must never
    // let a move overwrite an existing path (review focus).
    if (docsRef.current.some((doc) => doc.path === target)) {
      throw new Error(DUPLICATE_PATH_MESSAGE);
    }
    const source = selectedRange.path;
    const current = editorRef.current?.getValue() ?? bufferRef.current;
    const lines = current.split("\n");
    const selected = lines
      .slice(selectedRange.startLine - 1, selectedRange.endLine)
      .join("\n");
    const remainder = [
      ...lines.slice(0, selectedRange.startLine - 1),
      ...lines.slice(selectedRange.endLine),
    ].join("\n");
    const hash = await sha256Hex(current);
    const part = (
      path: string,
      kind: "create" | "replace",
      hunks: DiffPart["proposal"]["hunks"],
      proposedContent: string,
    ): DiffPart => ({
      type: "diff",
      id: crypto.randomUUID(),
      messageId: crypto.randomUUID(),
      proposal: { path, kind, hunks, originalHash: hash, proposedContent, reason: "Move to file" },
      status: "pending",
    });

    // Both halves go through the same acceptDiff path as an AI proposal, so
    // rooms, baselines and saves behave identically. If the source half fails,
    // compensate by deleting the destination we created: leaving it behind
    // would duplicate the text and block a retry with the same path.
    let createdDocId: string | null = null;
    const rollback = async () => {
      if (!createdDocId) return;
      const id = createdDocId;
      createdDocId = null;
      try {
        await deleteDocumentRequest(project.id, id);
        setDocs((prev) => prev.filter((doc) => doc.id !== id));
      } catch {
        // Best effort: the original error is the one worth surfacing.
      }
    };
    const createPart = part(target, "create", [], selected);
    let created: { ok: true } | { ok: false; error: string };
    try {
      created = await acceptDiff(
        createPart,
        diffContext(createPart, (doc) => {
          createdDocId = doc.id;
        }),
      );
    } catch (error) {
      await rollback();
      throw error;
    }
    if (!created.ok) {
      await rollback();
      throw new Error(created.error);
    }
    const sourcePart = part(
      source,
      "replace",
      structuredPatch(source, source, current, remainder, source, source).hunks,
      remainder,
    );
    let removed: { ok: true } | { ok: false; error: string };
    try {
      removed = await acceptDiff(sourcePart, diffContext(sourcePart));
    } catch (error) {
      await rollback();
      throw error;
    }
    if (!removed.ok) {
      await rollback();
      throw new Error(removed.error);
    }
    closeInlineMenu();
    setPanel(null);
    void afterMutation();
  };

  const onPdfDoubleClick = useCallback(
    (page: number, _x: number, y: number) => {
      const anchors =
        syncMap?.backward.find((entry) => entry.page === page)?.anchors ?? [];
      const anchor = nearestAnchor(anchors, y);
      if (!anchor) return;
      void openDocument(anchor.path).then(() => {
        editorRef.current?.revealLine(anchor.line);
      });
    },
    [syncMap, openDocument],
  );


  const afterMutation = () => {
    // The local state is already updated; refresh the RSC tree without a
    // visible flash.
    router.refresh();
  };

  const handleUploadFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setUploading(true);
    setUploadNote(null);
    try {
      const result = await uploadDocumentsRequest(project.id, files);
      if (result.documents.length > 0) {
        setDocs((prev) =>
          [
            ...prev.filter(
              (doc) => !result.documents.some((added) => added.path === doc.path),
            ),
            // Uploads come back as summaries. Until the RSC refresh supplies
            // the full records, treat them as non-collaborative (a blob-backed
            // .tex must never open a room). The load refresh corrects this.
            ...result.documents.map((doc) => ({
              ...doc,
              content: null,
              blobKey: "pending-upload",
            })),
          ].sort(byPath),
        );
        afterMutation();
      }
      if (result.skipped.length > 0) {
        setUploadNote(
          `${result.skipped.length} file${result.skipped.length === 1 ? "" : "s"} skipped (already in the project).`,
        );
      }
    } catch (e) {
      setUploadNote(e instanceof Error ? e.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  };

  const createFile = async (path: string) => {
    const doc = await createDocumentRequest(project.id, path);
    setDocs((prev) => [...prev.filter((d) => d.path !== doc.path), doc].sort(byPath));
    dispatch({ type: "open", path: doc.path });
    afterMutation();
  };

  const renameFile = async (path: string) => {
    if (!renameTarget) return;
    const from = renameTarget.path;
    const doc = await renameDocumentRequest(project.id, renameTarget.id, path);
    setDocs((prev) =>
      prev.map((d) => (d.id === doc.id ? { ...d, path: doc.path, kind: doc.kind } : d)).sort(byPath),
    );
    dispatch({ type: "rename", from, to: doc.path });
    afterMutation();
  };

  const deleteFile = async () => {
    if (!deleteTarget) return;
    const removed = deleteTarget;
    await deleteDocumentRequest(project.id, removed.id);
    setDocs((prev) => prev.filter((d) => d.id !== removed.id));
    dispatch({ type: "close", path: removed.path });
    afterMutation();
  };

  const download = (doc: DocumentSummary) => {
    window.location.assign(
      `/api/projects/${project.id}/documents/${doc.id}/download`,
    );
  };

  const chatPanel = (popped: boolean) => (
    <div
      data-testid={popped ? "chat-panel-popped" : "chat-panel"}
      className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-[color:var(--border-log)] bg-bg-sidepanel/85 backdrop-blur-xl backdrop-brightness-50"
    >
      {!popped ? (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize chat"
          onPointerDown={(event) => {
            const measured =
              chatSlotRef.current?.getBoundingClientRect().height ?? 0;
            chatDrag.current = {
              startY: event.clientY,
              startHeight:
                measured > 0
                  ? measured
                  : chatHeight ?? (chat.parts.length > 0 ? 420 : 260),
            };
            document.body.style.userSelect = "none";
          }}
          className="absolute left-1/2 top-1 z-10 h-1 w-10 -translate-x-1/2 cursor-row-resize rounded-full bg-[color:var(--border-outline)] transition-colors hover:bg-[color:var(--border-modal)]"
        />
      ) : null}
      <div className="mt-1 flex h-8 flex-none items-center justify-between border-b border-[color:var(--border-log)] px-3">
        {!popped ? (
          <button
            type="button"
            aria-label="New chat"
            title="New chat"
            onClick={newChat}
            className="flex h-6 w-6 items-center justify-center rounded-full text-text-editor-secondary hover:text-text-editor-primary"
          >
            <NewChatIcon />
          </button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-0.5">
            {!popped ? (
              <button
                type="button"
                aria-label="Close chat"
                title="Close chat"
                onClick={() =>
                  setView((current) => ({ ...current, assistant: false }))
                }
                className="flex h-6 w-6 items-center justify-center rounded-full text-text-editor-secondary hover:text-text-editor-primary"
              >
                <IconClose size={16} />
              </button>
            ) : null}
            <button
              type="button"
              aria-label={popped ? "Dock chat" : "Pop out chat"}
              title={popped ? "Dock chat" : "Pop out"}
              onClick={() => setChatPoppedOut((value) => !value)}
              className="flex h-6 w-6 items-center justify-center rounded-full text-text-editor-secondary hover:text-text-editor-primary"
            >
              <IconArrowRight size={16} className={popped ? "rotate-180" : undefined} />
            </button>
        </div>
      </div>
      <div className="min-h-0 flex-1">
          <Composer
            chat={chat}
            aiEnabled={aiEnabled}
            onReview={() =>
              chat.send(
                REVIEW_PROMPT,
                "Extra high",
                openTabs,
                paperReviewStatusMessage(),
              )
            }
            onUploadFiles={(files) => void handleUploadFiles(files)}
            onReviewDiff={(part) => setReviewingId(part.id)}
            documents={docs}
            selection={selection}
            onClearSelection={() => setSelection(null)}
            onNavigateToSelection={(range) =>
              editorRef.current?.revealRange(range.startLine, range.endLine)
            }
            beforeSend={() => flushLegacy()}
          />
      </div>
    </div>
  );

  return (
    <div
      ref={rootRef}
      data-testid="editor-root"
      style={
        {
          "--sidebar-width": layout.sidebarWidth,
          "--right-pane-width": chatPoppedOut ? "677px" : layout.rightPaneWidth,
        } as React.CSSProperties
      }
      className="grid h-screen grid-cols-[var(--sidebar-width)_minmax(480px,1fr)_var(--right-pane-width)] overflow-hidden pr-4"
    >
      <div className="relative min-h-0 min-w-0">
        {view.sidebar ? (
          <>
        <ProjectSidebar
          project={project}
          documents={docs}
          activePath={activePath}
          activeSection={activeSection}
          hiddenFiles={preferences.hiddenFiles}
          onSectionChange={setActiveSection}
          onOpenDocument={openDocument}
          onNewFile={() => setNewFileOpen(true)}
          onUploadFiles={(files) => void handleUploadFiles(files)}
          projects={projects}
          onSwitchProject={(id) => void switchProject(id)}
          onOpenDashboard={() => void leaveProject("/")}
          outline={outline}
          onOutlineNavigate={(line) => editorRef.current?.revealLine(line)}
          view={view}
          onViewChange={setView}
          onRenameDocument={setRenameTarget}
          onDeleteDocument={setDeleteTarget}
          onDownloadDocument={download}
          threads={threads}
          activeThreadId={activeThreadId}
          aiEnabled={aiEnabled}
          chatBusy={chat.status === "streaming"}
          onNewChat={newChat}
          onSelectThread={selectThread}
          onRenameThread={renameThread}
          onDeleteThread={deleteThread}
          onRegenerateThread={regenerateThread}
          teamChatEnabled={teamChatEnabled}
          teamMessages={teamMessages}
          canPostTeamChat={canPostTeamChat}
          teamBusy={teamBusy}
          onSendTeamMessage={(body) => void sendTeamMessage(body)}
          user={user}
          canInvite={canInvite}
          onInvite={() => setShareOpen(true)}
          participants={visibleParticipants}
        />
        {/* 1 px separator; drag to resize (240–480). */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          onPointerDown={onPointerDown}
          className={`absolute inset-y-0 right-0 w-px cursor-col-resize bg-[color:var(--border-log)] ${
            dragging ? "bg-[color:var(--border-brand)]" : ""
          }`}
        />
          </>
        ) : (
          <div className="flex h-full flex-col items-center border-r border-[color:var(--border-log)] bg-bg-sidepanel py-3">
            <button
              type="button"
              aria-label="Show sidebar"
              title="Show sidebar"
              onClick={() => setView((v) => ({ ...v, sidebar: true }))}
              className="flex h-8 w-8 items-center justify-center rounded-md text-text-editor-secondary hover:bg-nav-bg-hover hover:text-text-editor-primary"
            >
              <IconSliders size={16} />
            </button>
          </div>
        )}
      </div>

      {/* Centre column: the chat floats over the editor, like Prism, so the
          translucent panel lets code show through behind it. */}
      <div className="relative flex min-h-0 min-w-0 flex-col bg-bg-code">
        <div className="flex-none">
          <TabStrip
            tabs={tabDocs}
            active={activePath}
            onActivate={openDocument}
            onClose={(path) => dispatch({ type: "close", path })}
            onOpenChat={openChat}
            onRecompile={() => void compile()}
            tools={
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Tools"
                    className="flex h-9 flex-none items-center gap-2 rounded-full bg-[color:var(--button-primary-bg)] px-3 text-xs font-medium text-[color:var(--button-primary-text)]"
                  >
                    <IconTools size={14} />
                    Tools
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {INFO_TABS.map((tab) => (
                    <DropdownMenuItem key={tab} onSelect={() => setPanel(tab)}>
                      {tab}
                    </DropdownMenuItem>
                  ))}
                  <DropdownMenuItem onSelect={() => setShareOpen(true)}>
                    Share
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled>Export</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            }
            status={
              collabMode === "collab" && collab.status !== "connected" ? (
                <span
                  role="status"
                  data-testid="collab-status"
                  className="flex-none text-xs text-[color:var(--fg-warning)]"
                >
                  {collab.status === "offline" ? "Offline" : "Reconnecting…"}
                </span>
              ) : saveNote ? (
                <span
                  role="status"
                  aria-live="polite"
                  data-testid="save-note"
                  className={`flex-none text-xs ${
                    saveNote === "error" ? "text-fg-error" : "text-fg-tertiary"
                  }`}
                >
                  {saveNote === "error" ? "Save failed" : "Saving…"}
                </span>
              ) : compileNotice ? (
                <span role="alert" data-testid="compile-notice" className="flex-none text-xs text-fg-error">
                  {compileNotice}
                </span>
              ) : null
            }
          />
        </div>
        {view.code ? (
        <div
          data-testid="editor-area-placeholder"
          data-mode={collabMode}
          className="relative min-h-0 flex-1 overflow-hidden bg-bg-code"
        >
          {preview ? (
            <div
              data-testid="document-preview"
              className="h-full min-h-0 bg-bg-preview"
            >
              {preview.pdf ? (
                <PdfViewer
                  pdfUrl={preview.url}
                  revision={preview.doc.updatedAt}
                  darkMode={preferences.pdfDarkMode}
                />
              ) : (
                <div className="flex h-full items-center justify-center overflow-auto p-4">
                  <img
                    src={preview.url}
                    alt={preview.doc.path}
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
              )}
            </div>
          ) : activePath ? (
            <MonacoEditor
              ref={editorRef}
              path={activePath}
              value={buffer}
              language={activePath.endsWith(".bib") ? "bibtex" : "latex"}
              theme={isDark ? "crixet" : "crixet-light"}
              preferences={preferences}
              // Nothing is editable until this document's content has been
              // loaded; typing into the empty placeholder would replace the
              // real file with what was typed. Room editors write through the
              // Yjs binding; viewers stay read-only (the server enforces it
              // on every update frame too).
              readOnly={
                activePath !== loadedPath || collabReadOnly
              }
              onChange={onBufferChange}
              onCursorChange={onCursor}
              onCursorPosition={onFormulaCursor}
              onSelectionChange={(range) => {
                // An empty selection is just a cursor click: keep the chip,
                // but the inline menu must drop its stale line range.
                if (range && activePath) {
                  setSelection({ path: activePath, ...range });
                  setLiveSelection({ path: activePath, ...range });
                } else if (!range) {
                  setLiveSelection(null);
                }
              }}
              onContextMenu={(point) => setContextMenu(point)}
              onInlineMenuAnchor={setInlineAnchorNode}
              inlineMenuOpen={inlineMenuOpen}
              showEmptyLineHint={aiEnabled && !preview}
            />
          ) : null}
          {formula && !formulaDismissed && !preview ? (
            <div className="absolute right-3 top-3 z-20 max-w-[80%]">
              <FormulaPreview
                source={formula.source}
                displayMode={formula.displayMode}
                onClose={() => setFormulaDismissed(true)}
              />
            </div>
          ) : null}
          {inlineAnchorNode && aiEnabled && !preview
            ? createPortal(
                <InlineAiMenu
                  selection={liveSelection}
                  onProofread={() => sendInline(PROOFREAD_PROMPT, "Proofread selection")}
                  onComment={() => void addComment()}
                  onMoveTo={() => {
                    closeInlineMenu();
                    setMoveToOpen(true);
                  }}
                  onEdit={() => sendInline(EDIT_SELECTION_PROMPT, "Edit selection")}
                  prompt={inlinePrompt}
                  onPromptChange={setInlinePrompt}
                  onSend={sendInlinePrompt}
                  onClose={closeInlineMenu}
                  inputRef={inlineInputRef}
                />,
                inlineAnchorNode,
              )
            : null}
          {reviewingPart ? (
            <DiffWidget
              part={reviewingPart}
              original={
                reviewingPart.proposal.path === activePath
                  ? editorRef.current?.getValue() ?? buffer
                  : ""
              }
              projectId={project.id}
              threadId={chat.threadId}
              theme={isDark ? "crixet" : "crixet-light"}
              stale={diffStale}
              busy={chat.status === "streaming"}
              onAccept={acceptPart}
              onReject={async () => {}}
              onRerun={(part) => {
                chat.rerun(part);
                setReviewingId(null);
              }}
              onStatus={(part, status) => {
                chat.setDiffStatus(part.id, status);
                if (status === "accepted") setReviewingId(null);
              }}
              onAcceptAll={() => void acceptAll()}
            />
          ) : null}
        </div>
        ) : (
          <div data-testid="editor-area-hidden" className="min-h-0 flex-1 bg-bg-code" />
        )}
        {view.assistant && !chatPoppedOut ? (
        <div
          ref={chatSlotRef}
          data-testid="composer-slot-placeholder"
          className="absolute inset-x-0 bottom-0 p-2"
          style={{
            height:
              chatHeight !== null
                ? `${chatHeight}px`
                : chat.parts.length > 0
                  ? "min(45vh, 420px)"
                  : "260px",
          }}
        >
          {chatPanel(false)}
        </div>
        ) : null}
      </div>

      {/* Right column (PDF / info panel). Wrapped so the divider between it and
          the editor can be dragged; the hook writes --right-pane-width. */}
      <div className="relative min-h-0 min-w-0">
      {view.assistant && chatPoppedOut ? (
        <div data-testid="chat-popped-slot" className="h-full p-2">
          {chatPanel(true)}
        </div>
      ) : view.pdf ? (
      <>
      {panel ? (
        <div data-testid="pdf-pane" className="h-full min-h-0 bg-bg-code p-2">
          <div className="h-full overflow-hidden rounded-t-lg bg-bg-sidepanel">
            <InfoPanel tab={panel} onTab={setPanel} onClose={() => setPanel(null)}>
              {panel === "Logs" ? (
                <Logs
                  diagnostics={diagnostics}
                  log={log}
                  onJump={(diagnostic) => {
                    setPanel(null);
                    const line = (diagnostic.line ?? 0) + 1;
                    if (diagnostic.file) {
                      void openDocument(diagnostic.file).then(() => {
                        // The model swap commits in the path-change effect after
                        // the render; wait one frame before moving the cursor.
                        setTimeout(
                          () => editorRef.current?.revealLine(line),
                          50,
                        );
                      });
                    } else {
                      setTimeout(
                        () => editorRef.current?.revealLine(line),
                        50,
                      );
                    }
                  }}
                  onFix={(targets) => {
                    setPanel(null);
                    void chat.send(FIX_PROMPT(targets), "Medium", openTabs);
                  }}
                  aiEnabled={aiEnabled}
                />
              ) : panel === "Project Info" ? (
                <ProjectInfo stats={stats} />
              ) : panel === "Versions" ? (
                <Versions rows={snapshotRows} onRestore={restoreBatch} />
              ) : panel === "Comments" ? (
                <Comments comments={comments} />
              ) : (
                <div className="p-4 text-sm text-fg-tertiary" />
              )}
            </InfoPanel>
          </div>
        </div>
      ) : pdfUrl ? (
        <div data-testid="pdf-pane" className="flex h-full min-h-0 flex-col bg-bg-code p-2">
          <CompileErrorBanner
            diagnostic={errorDiagnostic}
            onOpenLogs={() => setPanel("Logs")}
          />
          {/* The sheet stays light in both themes (tokens.css keeps --bg-preview
              near-white even in dark mode), while the app's foreground is light
              in dark mode — so the toolbar on it inherited white-on-white and
              its icons and labels disappeared. The preview ink token is dark in
              both themes; opting in here covers the chrome, the search pill's
              border and any other inherited text on the sheet. */}
          <div
            data-testid="pdf-preview-sheet"
            className={`relative flex min-h-0 flex-1 flex-col overflow-hidden bg-bg-preview text-[color:var(--text-preview-primary)] ${
              errorDiagnostic ? "rounded-t-none" : "rounded-t-lg"
            }`}
          >
            {/* No `relative` here on purpose: PdfChrome's floating bar is
                absolutely positioned and must resolve against the sheet, not
                against this 52 px toolbar row — otherwise `bottom-3` pinned it
                on top of the toolbar. `z-10` still applies (this is a flex
                item), so the toolbar stays above the viewer. */}
            <div className="z-10">
              <PdfChrome
                state={pillState({
                  render: renderStatus,
                  isCurrent: liveRender?.isCurrent ?? false,
                  dirty,
                  currentRevision: currentOverride ?? liveRender?.revision ?? null,
                })}
                page={page}
                numPages={numPages}
                zoom={zoom}
                onPage={(next) => {
                  // The viewer reports the page from scroll position, so just
                  // setting state would be undone by the sync observer.
                  setPage(next);
                  pdfPageRef.current?.goToPage(next);
                }}
                onZoom={setZoom}
                onZoomToFit={() => {
                  void pdfPageRef.current?.fitWidth().then((percent) => {
                    if (percent !== null) {
                      setZoom(Math.min(400, Math.max(50, percent)));
                    }
                  });
                }}
                onRefresh={() => void compile()}
                onGoToPdf={() => revealPdfLine(cursorLine.current)}
                onSearch={() => setSearchOpen(true)}
                pdfUrl={pdfUrl}
                pdfBytes={
                  pdfRevision
                    ? getLocalPdfBytes(project.id, pdfRevision)
                    : null
                }
                mainFile={liveRender?.mainFile ?? null}
                durationMs={liveRender?.durationMs ?? null}
                isCurrent={liveRender?.isCurrent ?? false}
                revision={liveRender?.revision ?? null}
                darkMode={preferences.pdfDarkMode}
                zoomShortcuts={preferences.pdfZoomShortcuts}
              />
            </div>
            <div className="min-h-0 flex-1">
              <PdfViewer
                pdfUrl={pdfUrl}
                revision={liveRender?.revision ?? ""}
                searchQuery={pdfQuery}
                zoom={zoom / 100}
                darkMode={preferences.pdfDarkMode}
                onNumPages={setNumPages}
                onPageChange={setPage}
                onPageDoubleClick={onPdfDoubleClick}
                onTextSelect={(page, text, geometry) =>
                  setPdfTextSelection(
                    project.id,
                    text ? { page, text, geometry } : null,
                  )
                }
                pageRef={pdfPageRef}
              />
            </div>
            {searchOpen ? (
              <PdfSearch
                query={pdfQuery}
                onQuery={setPdfQuery}
                onClose={() => {
                  setSearchOpen(false);
                  setPdfQuery("");
                }}
              />
            ) : null}
          </div>
        </div>
      ) : (
        <PdfPane />
      )}
        {/* 1 px separator; drag to resize the preview (360–1400). */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize preview pane"
          onPointerDown={onPreviewPointerDown}
          className={`absolute inset-y-0 left-0 w-px cursor-col-resize bg-[color:var(--border-log)] ${
            previewDragging ? "bg-[color:var(--border-brand)]" : ""
          }`}
        />
      </>
      ) : null}
      </div>

      <ShareDialog
        open={shareOpen}
        projectId={project.id}
        projectName={project.name}
        canManage={canManage}
        participants={visibleParticipants}
        onClose={() => setShareOpen(false)}
      />

      {contextMenu ? (
        <EditorContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          editor={editorRef.current?.getEditor() ?? null}
          documents={docs}
          onClose={() => setContextMenu(null)}
          onOpenDocument={(path) => {
            setContextMenu(null);
            void openDocument(path);
          }}
        />
      ) : null}

      <NewFileDialog
        open={newFileOpen}
        existingPaths={paths}
        onSubmit={createFile}
        onOpenChange={setNewFileOpen}
      />
      <MoveToFileDialog
        open={moveToOpen}
        existingPaths={paths}
        onSubmit={moveSelectionToFile}
        onOpenChange={setMoveToOpen}
      />
      <RenameFileDialog
        document={renameTarget}
        existingPaths={paths.filter((p) => p !== renameTarget?.path)}
        onSubmit={renameFile}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null);
        }}
      />
      <DeleteFileDialog
        document={deleteTarget}
        onConfirm={deleteFile}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      />

      <FileDropOverlay onFiles={(files) => void handleUploadFiles(files)} />
      {uploading || uploadNote ? (
        <div className="pointer-events-none fixed bottom-5 left-1/2 z-40 -translate-x-1/2 rounded-full border border-[color:var(--border-outline)] bg-bg-code px-4 py-2 text-xs text-text-editor-primary shadow-lg">
          {uploading ? "Uploading files…" : uploadNote}
        </div>
      ) : null}
    </div>
  );
}