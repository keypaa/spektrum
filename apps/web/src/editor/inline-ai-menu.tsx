"use client";

import type { ReactElement } from "react";
import type { LineSelection } from "@/app/(app)/u/[projectId]/composer/use-chat";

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
/** Ctrl+K only presets the existing composer — it never starts a new thread. */
export const CTRL_K_PROMPT = "What would you like to change in this document?";

export interface InlineAiMenuProps {
  /** Null when the caret is collapsed; every action then stays disabled. */
  selection: LineSelection | null;
  onProofread(): void;
  onComment(): void;
  onMoveTo(): void;
  onEdit(): void;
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
}: InlineAiMenuProps): ReactElement {
  const disabled = !selection;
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
      className="z-30 flex w-max items-center gap-0.5 rounded-lg border border-[color:var(--border-modal)] bg-bg-sidepanel p-1 text-xs text-text-editor-primary shadow-lg"
    >
      {INLINE_MENU_ITEMS.map((label) => (
        <button
          key={label}
          type="button"
          role="menuitem"
          disabled={disabled}
          onClick={handlers[label]}
          className="whitespace-nowrap rounded-md px-2 py-1 hover:bg-nav-bg-hover disabled:cursor-not-allowed disabled:opacity-40"
        >
          {label}
        </button>
      ))}
      <kbd className="ml-1 rounded border border-[color:var(--border-log)] px-1 text-[10px] text-text-editor-tertiary">
        Ctrl K
      </kbd>
    </div>
  );
}
