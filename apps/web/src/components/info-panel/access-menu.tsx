"use client";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@spektrum/ui";
import { IconChevronDown } from "@spektrum/ui/icons";
import type { AccessRole } from "./share-dialog";

/** Owner-only role/remove menu for a person or pending invite. */
export function AccessMenu({
  role,
  onRole,
  onRemove,
  disabled,
  label,
}: {
  role: AccessRole;
  onRole(role: AccessRole): void;
  onRemove(): void;
  disabled?: boolean;
  label: string;
}): React.ReactElement {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          disabled={disabled}
          className="flex flex-none items-center gap-1 rounded-md px-1 text-xs text-fg-tertiary transition-colors hover:bg-nav-bg-hover disabled:opacity-50"
        >
          {role === "editor" ? "can edit" : "can view"}
          <IconChevronDown size={12} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[140px]">
        <DropdownMenuItem onSelect={() => onRole("viewer")}>
          {role === "viewer" ? "✓ " : ""}can view
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onRole("editor")}>
          {role === "editor" ? "✓ " : ""}can edit
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onRemove}>remove</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
