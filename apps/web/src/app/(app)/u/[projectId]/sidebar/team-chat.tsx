"use client";

import { useState, type ReactElement, type KeyboardEvent } from "react";

/** Wire shape of /api/projects/:id/messages — author metadata is joined server-side. */
export interface TeamChatMessage {
  id: string;
  authorName: string;
  authorColour: string;
  body: string;
  createdAt: string;
}

/**
 * Registered contributors' project chat (design decision 6). The composer is
 * rendered only for owners/members; link guests receive a read-only view (and
 * the API denies them with 403). Messages render oldest-first.
 */
export function TeamChat({
  messages,
  canPost,
  busy = false,
  onSend,
}: {
  messages: TeamChatMessage[];
  canPost: boolean;
  busy?: boolean;
  onSend(body: string): void | Promise<void>;
}): ReactElement {
  const [draft, setDraft] = useState("");

  const send = (): void => {
    const body = draft.trim();
    if (!body || busy) return;
    void onSend(body);
    setDraft("");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    send();
  };

  return (
    <section
      data-testid="team-chat"
      aria-label="Team chat"
      className="flex flex-col gap-1 rounded-lg border border-[color:var(--border-log)] px-2 py-2"
    >
      <div data-testid="team-messages" className="flex max-h-56 flex-col gap-2 overflow-y-auto">
        {messages.length === 0 ? (
          <p className="text-xs text-text-editor-tertiary">No team messages yet</p>
        ) : (
          messages.map((message) => (
            <div
              key={message.id}
              data-testid={`team-message-${message.id}`}
              className="flex items-start gap-2 text-xs"
            >
              <span
                data-testid="team-author-chip"
                aria-hidden="true"
                style={{ backgroundColor: message.authorColour }}
                className="mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-full text-[10px] font-medium text-white"
              >
                {message.authorName.charAt(0).toUpperCase()}
              </span>
              <span className="min-w-0">
                <span className="mr-1 font-medium text-text-editor-primary">
                  {message.authorName}
                </span>
                <span className="break-words text-text-editor-secondary">{message.body}</span>
              </span>
            </div>
          ))
        )}
      </div>
      {canPost ? (
        <div className="mt-1 flex items-center gap-1">
          <input
            aria-label="Message team"
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Message the team"
            className="h-7 min-w-0 flex-1 rounded-md border border-[color:var(--border-outline)] bg-bg-app px-2 text-xs text-text-editor-primary placeholder:text-text-editor-tertiary"
          />
          <button
            type="button"
            aria-label="Send team message"
            disabled={busy || draft.trim() === ""}
            onClick={send}
            className="h-7 flex-none rounded-md px-2 text-xs text-text-editor-secondary hover:text-text-editor-primary disabled:opacity-50"
          >
            Send
          </button>
        </div>
      ) : null}
    </section>
  );
}
