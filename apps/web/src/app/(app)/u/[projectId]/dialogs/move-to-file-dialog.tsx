"use client";

import { useEffect, useState } from "react";
import {
  Dialog,
  DialogAction,
  DialogCancel,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
} from "@spektrum/ui";
import {
  DUPLICATE_PATH_MESSAGE,
  normalizeNewFileName,
} from "@/lib/document-client";

/** Small destination picker for the inline "Move to file" action. */
export function MoveToFileDialog({
  open,
  existingPaths,
  onSubmit,
  onOpenChange,
}: {
  open: boolean;
  existingPaths: string[];
  onSubmit(path: string): Promise<void>;
  onOpenChange(open: boolean): void;
}) {
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (open) {
      setPath("");
      setError(null);
    }
  }, [open]);

  const submit = async (): Promise<void> => {
    const target = normalizeNewFileName(path);
    if (!target || pending) return;
    // Never overwrite an existing document (review focus). The shell repeats
    // this check against its live doc list at apply time.
    if (existingPaths.includes(target)) {
      setError(DUPLICATE_PATH_MESSAGE);
      return;
    }
    setPending(true);
    setError(null);
    try {
      await onSubmit(target);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : DUPLICATE_PATH_MESSAGE);
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Move to file</DialogTitle>
          <DialogDescription>Enter the destination path.</DialogDescription>
        </DialogHeader>
        <Input
          aria-label="Destination path"
          autoFocus
          value={path}
          onChange={(event) => setPath(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void submit();
            }
          }}
        />
        {error ? (
          <p role="alert" className="text-xs text-fg-error">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <DialogCancel disabled={pending}>Cancel</DialogCancel>
          <DialogAction
            disabled={pending || !path.trim()}
            onClick={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            Move
          </DialogAction>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
