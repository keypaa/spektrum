"use client";

import type { ReactElement, RefObject } from "react";
import type { LineSelection } from "@/app/(app)/u/[projectId]/composer/use-chat";
import {
  IconArrowUp,
  IconChat,
  IconEye,
  IconFile,
  IconSparkle,
} from "@spektrum/ui/icons";

/** Prism's four inline actions, in the captured order (design §Goals). */
export const INLINE_MENU_ITEMS = [
  "Proofread",
  "Comment",
  "Move to file",
  "Edit with AI",
] as const;

export const PROOFREAD_PROMPT =
  "Proofread the selected text. List concrete corrections and explain each one briefly; do not edit the file yourself.";
export const EDIT_SELECTION_PROMPT =
  "Edit the selected text for clarity, correctness and LaTeX style. Propose a diff with the revised text.";

const ITEM_ICONS = {
  Proofread: IconEye,
  Comment: IconChat,
  "Move to file": IconFile,
  "Edit with AI": IconSparkle,
} as const;

export interface InlineAiMenuProps {
  /** Null when the caret is collapsed; every action then stays disabled. */
  selection: LineSelection | null;
  onProofread(): void;
  onComment(): void;
  onMoveTo(): void;
  onEdit(): void;
  /** Controlled value of the inline prompt row. */
  prompt: string;
  onPromptChange(value: string): void;
  onSend(text: string): void;
  onClose(): void;
  /** Lets the shell focus/select the row on repeated Ctrl+K. */
  inputRef?: RefObject<HTMLTextAreaElement | null>;
}

/**
 * The React half of the Monaco content widget. The widget owns the DOM node
 * this menu is portalled into, so the overlay follows the cursor across Yjs
 * rebinds and model swaps without a second positioning system.
 */
export function InlineAiMenu({
  selection,
  onProofread,
  onComment,
  onMoveTo,
  onEdit,
  prompt,
  onPromptChange,
  onSend,
  onClose,
  inputRef,
}: InlineAiMenuProps): ReactElement {
  const disabled = !selection;
  const trimmed = prompt.trim();
  const handlers = {
    Proofread: onProofread,
    Comment: onComment,
    "Move to file": onMoveTo,
    "Edit with AI": onEdit,
  };
  return (
    <div
      role="menu"
      aria-label="Inline AI menu"
      data-testid="inline-ai-menu"
      className="z-30 flex w-72 flex-col rounded-lg border border-[color:var(--border-modal)] bg-bg-sidepanel p-1.5 shadow-lg"
    >
      {INLINE_MENU_ITEMS.map((label) => {
        const ItemIcon = ITEM_ICONS[label];
        return (
          <button
            key={label}
            type="button"
            role="menuitem"
            disabled={disabled}
            onClick={handlers[label]}
            className={
              "flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-[15px] text-text-editor-secondary hover:bg-nav-bg-hover disabled:cursor-not-allowed disabled:opacity-40" +
              (label === "Edit with AI"
                ? " mt-1 border-t border-[color:var(--border-log)] pt-3"
                : "")
            }
          >
            <ItemIcon size={18} className="shrink-0" />
            <span>{label}</span>
            {label === "Edit with AI" ? (
              <IconArrowUp size={16} className="ml-auto shrink-0" />
            ) : null}
          </button>
        );
      })}
      <div className="mt-1 flex items-center gap-2 border-t border-[color:var(--border-log)] px-2 pt-2">
        <textarea
          ref={inputRef}
          aria-label="Ask AI inline"
          data-testid="inline-ai-prompt"
          rows={1}
          value={prompt}
          placeholder="Enter prompt to modify"
          onChange={(event) => onPromptChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              onClose();
              return;
            }
            // An IME confirmation also arrives as Enter; never send mid-composition.
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if (event.key !== "Enter" || event.shiftKey) return;
            event.preventDefault();
            if (trimmed) onSend(trimmed);
          }}
          className="w-full flex-1 resize-none rounded-md border border-[color:var(--border-log)] bg-bg-editor px-2 py-1.5 text-[13px] text-text-editor-primary outline-none placeholder:text-text-editor-tertiary"
        />
        <button
          type="button"
          aria-label="Send inline prompt"
          disabled={trimmed === ""}
          onClick={() => onSend(trimmed)}
          className="whitespace-nowrap rounded-md px-2 py-1 hover:bg-nav-bg-hover disabled:cursor-not-allowed disabled:opacity-40"
        >
          Send
        </button>
      </div>
    </div>
  );
}
