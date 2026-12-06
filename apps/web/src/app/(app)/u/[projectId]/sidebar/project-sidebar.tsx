"use client";

import { useMemo, useRef, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@spektrum/ui";
import {
  IconCheck,
  IconChevronDown,
  IconFile,
  IconFileBib,
  IconFileCsv,
  IconFileImage,
  IconFileTex,
  IconPlus,
  IconSearch,
  IconUpload,
  IconUserPlus,
} from "@spektrum/ui/icons";
import type { DocumentSummary, DocumentKind } from "@/lib/documents";
import { matchHiddenFile } from "@/lib/hidden-files";
import { FileRow } from "./file-row";
import { ChatList, type ChatThreadSummary } from "./chat-list";
import type { TeamChatMessage } from "./team-chat";
import { AccountChip } from "./account-chip";
import { Logo } from "./logo";
import { ViewControlsMenu, type ViewVisibility } from "./view-controls";
import { OutlinePanel } from "./outline-panel";
import type { OutlineNode } from "@/lib/outline";

export interface ProjectSidebarProps {
  project: { id: string; name: string };
  documents: DocumentSummary[];
  activePath: string | null;
  activeSection: "files" | "chats";
  hiddenFiles?: readonly string[];
  onSectionChange(section: "files" | "chats"): void;
  onOpenDocument(path: string): void;
  onNewFile(): void;
  onUploadFiles(files: File[]): void;
  projects: Array<{ id: string; name: string }>;
  onSwitchProject(projectId: string): void;
  onOpenDashboard(): void;
  outline: OutlineNode[];
  onOutlineNavigate(line: number): void;
  view: ViewVisibility;
  onViewChange(next: ViewVisibility): void;
  onRenameDocument(doc: DocumentSummary): void;
  onDeleteDocument(doc: DocumentSummary): void;
  onDownloadDocument(doc: DocumentSummary): void;
  threads: ChatThreadSummary[];
  activeThreadId: string | null;
  aiEnabled: boolean;
  chatBusy?: boolean;
  onNewChat(): void;
  onSelectThread(thread: ChatThreadSummary): void;
  onRenameThread(thread: ChatThreadSummary, title: string): void;
  onDeleteThread(thread: ChatThreadSummary): void;
  onRegenerateThread(thread: ChatThreadSummary): void;
  teamChatEnabled?: boolean;
  teamMessages?: TeamChatMessage[];
  canPostTeamChat?: boolean;
  teamBusy?: boolean;
  onSendTeamMessage?: ((body: string) => void | Promise<void>) | undefined;
  user: { name: string; email?: string };
  /** Registered owner/member only — email alone does not grant sharing. */
  canInvite?: boolean;
  /** Opens the Share dialog; only shown for registered principals. */
  onInvite(): void;
  /** Live awareness presence from the collaboration hook. */
  participants?: Array<{ name: string; colour: string }>;
}

export function kindIcon(kind: DocumentKind): typeof IconFile {
  switch (kind) {
    case "tex":
      return IconFileTex;
    case "bib":
      return IconFileBib;
    case "csv":
      return IconFileCsv;
    case "img":
      return IconFileImage;
    default:
      return IconFile;
  }
}

export function ProjectSidebar({
  project,
  documents,
  activePath,
  activeSection,
  hiddenFiles = [],
  onSectionChange,
  onOpenDocument,
  onNewFile,
  onUploadFiles,
  projects,
  onSwitchProject,
  onOpenDashboard,
  outline,
  onOutlineNavigate,
  view,
  onViewChange,
  onRenameDocument,
  onDeleteDocument,
  onDownloadDocument,
  threads,
  activeThreadId,
  aiEnabled,
  chatBusy = false,
  onNewChat,
  onSelectThread,
  onRenameThread,
  onDeleteThread,
  onRegenerateThread,
  teamChatEnabled = false,
  teamMessages = [],
  canPostTeamChat = false,
  teamBusy = false,
  onSendTeamMessage,
  user,
  canInvite = Boolean(user.email),
  onInvite,
  participants = [],
}: ProjectSidebarProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return documents
      .filter((d) => !matchHiddenFile(d.path, hiddenFiles))
      .filter((d) => (needle ? d.path.toLowerCase().includes(needle) : true))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }, [documents, hiddenFiles, query]);

  return (
    <div
      data-testid="project-sidebar"
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-bg-sidepanel"
    >
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        aria-label="Choose files to upload"
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          if (files.length > 0) onUploadFiles(files);
          event.target.value = "";
        }}
      />
      {/* Prism-style header: home logo, then project switcher + account. */}
      <div className="flex h-12 flex-none items-center justify-between px-4">
        <button
          type="button"
          aria-label="Go to homepage"
          title="All projects"
          onClick={onOpenDashboard}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-text-editor-primary transition-opacity hover:opacity-80"
        >
          <Logo size={28} />
        </button>
        <ViewControlsMenu value={view} onChange={onViewChange} />
      </div>

      <div className="mx-3 mt-1 flex flex-row items-center gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Switch project"
              className="flex min-h-9 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-xl border border-[color:var(--border-outline)] px-3 py-1.5 text-left text-sm outline-none transition-colors hover:border-[color:var(--border-modal)] hover:bg-nav-bg-hover"
            >
              <span className="min-w-0 flex-1 select-none overflow-hidden text-ellipsis text-nowrap font-medium">
                {project.name}
              </span>
              <IconChevronDown size={16} className="flex-none" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-[220px]">
            {projects.map((entry) => (
              <DropdownMenuItem
                key={entry.id}
                onSelect={() => {
                  if (entry.id !== project.id) onSwitchProject(entry.id);
                }}
              >
                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                {entry.id === project.id ? (
                  <IconCheck size={14} className="flex-none" />
                ) : null}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onOpenDashboard}>
              All projects
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {/* Prism puts the collaborator stack and the Invite control here; the
            account chip lives at the bottom of the sidebar instead. */}
        <div className="flex flex-none items-center gap-1.5">
          {participants.length > 0 ? (
            <div
              data-testid="presence-avatars"
              className="flex flex-none items-center -space-x-2"
              title="People here now"
            >
              {participants.slice(0, 3).map((person, index) => (
                <span
                  key={`${person.name}-${index}`}
                  data-testid="presence-avatar"
                  title={person.name}
                  aria-label={person.name}
                  className="flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-medium text-white ring-2 ring-bg-sidepanel"
                  style={{ backgroundColor: person.colour }}
                >
                  {person.name.charAt(0).toUpperCase()}
                </span>
              ))}
              {participants.length > 3 ? (
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-bg-tertiary text-[11px] text-text-editor-secondary ring-2 ring-bg-sidepanel">
                  +{participants.length - 3}
                </span>
              ) : null}
            </div>
          ) : null}
          {canInvite && user.email ? (
            <button
              type="button"
              aria-label="Invite"
              title="Invite people"
              onClick={onInvite}
              className="flex h-8 w-8 flex-none items-center justify-center rounded-full text-text-editor-secondary transition-colors hover:bg-nav-bg-hover hover:text-text-editor-primary"
            >
              <IconUserPlus size={16} />
            </button>
          ) : null}
        </div>
      </div>

      {/* Files / Chats underline row with the search and plus buttons. */}
      <div className="mt-3 px-4">
        <div className="-mx-4 flex gap-3 px-4">
          {(["files", "chats"] as const).map((tab) => {
            const active = activeSection === tab;
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSectionChange(tab)}
                className={`flex h-10 cursor-pointer items-start pt-1.5 text-sm transition-colors ${
                  active
                    ? "text-text-editor-primary"
                    : "text-text-editor-secondary hover:text-text-editor-primary"
                }`}
              >
                <span
                  className={`border-b-2 pb-1 ${
                    active ? "border-text-editor-primary" : "border-transparent"
                  }`}
                >
                  {tab === "files" ? "Files" : "Chats"}
                </span>
              </button>
            );
          })}
          <div className="-mr-2 ml-auto flex items-center gap-1 pb-2">
            <button
              type="button"
              aria-label="Upload files"
              title="Upload files"
              onClick={() => uploadInputRef.current?.click()}
              className="flex h-8 w-8 flex-none items-center justify-center rounded-full text-text-editor-secondary hover:text-text-editor-primary"
            >
              <IconUpload size={16} />
            </button>
            <button
              type="button"
              aria-label="Search"
              onClick={() => setSearchOpen((v) => !v)}
              className="flex h-8 w-8 flex-none items-center justify-center rounded-full text-text-editor-secondary hover:text-text-editor-primary"
            >
              <IconSearch size={16} />
            </button>
            <button
              type="button"
              aria-label={activeSection === "files" ? "New file" : "New chat"}
              onClick={activeSection === "files" ? onNewFile : onNewChat}
              className="flex h-8 w-8 flex-none items-center justify-center rounded-full text-text-editor-secondary hover:text-text-editor-primary"
            >
              <IconPlus size={16} />
            </button>
          </div>
        </div>
      </div>

      {/* Search field (revealed by the search button). */}
      {searchOpen ? (
        <div className="px-4 pt-2">
          <input
            type="text"
            aria-label="Search"
            placeholder="Search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-8 w-full rounded-lg border border-[color:var(--border-outline)] bg-bg-app px-2 text-xs text-text-editor-primary placeholder:text-text-editor-tertiary"
          />
        </div>
      ) : null}

      {/* File list. */}
      <div
        data-testid="file-list"
        className="mt-1 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-4 pb-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {activeSection === "chats" ? (
          threads.length === 0 && !teamChatEnabled ? (
            <div className="flex flex-col items-center px-2 py-6 text-center text-sm text-text-editor-tertiary">
              No chats yet
            </div>
          ) : (
            <ChatList
              threads={threads}
              activeThreadId={activeThreadId}
              aiEnabled={aiEnabled}
              busy={chatBusy}
              onSelect={onSelectThread}
              onRename={onRenameThread}
              onDelete={onDeleteThread}
              onRegenerate={onRegenerateThread}
              teamChatEnabled={teamChatEnabled}
              teamMessages={teamMessages}
              canPostTeamChat={canPostTeamChat}
              teamBusy={teamBusy}
              onSendTeamMessage={onSendTeamMessage}
            />
          )
        ) : visible.length === 0 && query ? (
          <div className="px-2 py-2 text-sm text-text-editor-tertiary">
            No files match your search.
          </div>
        ) : (
          visible.map((doc) => (
            <FileRow
              key={doc.id}
              doc={doc}
              active={activePath === doc.path}
              onOpen={() => onOpenDocument(doc.path)}
              onRename={() => onRenameDocument(doc)}
              onDelete={() => onDeleteDocument(doc)}
              onDownload={() => onDownloadDocument(doc)}
            />
          ))
        )}
      </div>

      {/* Section outline of the active document, then the user chip. */}
      <OutlinePanel items={outline} onNavigate={onOutlineNavigate} />
      <AccountChip user={user} />
    </div>
  );
}