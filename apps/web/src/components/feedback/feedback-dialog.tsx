"use client";

// Prism-style feedback modal (collaboration-sharing design §3). No third-party
// service: the dialog posts to our own /api/feedback, which stores the rating
// in Postgres and rate-limits by the trusted forwarded hop.
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@spektrum/ui";

type Rating = "helpful" | "needs_work";
type Status = "idle" | "success" | "error";

export function FeedbackDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  const [rating, setRating] = useState<Rating | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>("idle");

  // A fresh open starts a fresh submission; a success must not linger when the
  // menu is used again later.
  useEffect(() => {
    if (!open) return;
    setRating(null);
    setComment("");
    setStatus("idle");
  }, [open]);

  const submit = async () => {
    if (!rating || busy) return;
    setBusy(true);
    setStatus("idle");
    try {
      const body: { rating: Rating; comment?: string } = { rating };
      const trimmed = comment.trim();
      if (trimmed) body.comment = trimmed;
      const response = await fetch("/api/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error("feedback rejected");
      setStatus("success");
      setRating(null);
      setComment("");
    } catch {
      setStatus("error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogTitle>Give feedback</DialogTitle>
        <DialogDescription>
          Tell the Spektrum team what worked or what needs improvement.
        </DialogDescription>

        {status === "success" ? (
          <>
            <p role="status" className="py-2 text-sm text-fg-primary">
              Thanks for helping improve Spektrum
            </p>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => onOpenChange(false)}
                className="h-9 rounded-full bg-button-primary-bg px-4 text-sm text-button-primary-text"
              >
                Done
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                aria-pressed={rating === "helpful"}
                onClick={() => {
                  setRating("helpful");
                  setStatus("idle");
                }}
                className={`rounded-xl border px-4 py-3 text-sm ${
                  rating === "helpful"
                    ? "border-button-primary-bg bg-button-secondary-bg text-text-editor-primary"
                    : "border-border-outline text-text-editor-secondary"
                }`}
              >
                Helpful
              </button>
              <button
                type="button"
                aria-pressed={rating === "needs_work"}
                onClick={() => {
                  setRating("needs_work");
                  setStatus("idle");
                }}
                className={`rounded-xl border px-4 py-3 text-sm ${
                  rating === "needs_work"
                    ? "border-button-primary-bg bg-button-secondary-bg text-text-editor-primary"
                    : "border-border-outline text-text-editor-secondary"
                }`}
              >
                Needs work
              </button>
            </div>

            <label htmlFor="feedback-comment" className="block text-sm text-text-editor-secondary">
              Comment (optional)
            </label>
            <textarea
              id="feedback-comment"
              aria-label="Comment (optional)"
              rows={3}
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              className="w-full rounded-md border border-border-outline bg-transparent p-2 text-sm text-text-editor-primary"
            />

            {status === "error" ? (
              <p role="alert" className="text-sm text-fg-error">
                Failed to send feedback
              </p>
            ) : null}

            <div className="flex justify-end">
              <button
                type="button"
                disabled={!rating || busy}
                aria-disabled={!rating || busy}
                onClick={() => void submit()}
                className="h-9 rounded-full bg-button-primary-bg px-4 text-sm text-button-primary-text disabled:cursor-not-allowed disabled:opacity-50"
              >
                Send feedback
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
