"use client";

import type { CommentRow } from "@/lib/comments";

export function Comments({ comments = [] }: { comments?: CommentRow[] }): React.ReactElement {
  return (
    <div className="flex flex-col gap-2 p-2">
      <div className="flex items-center gap-2">
        <select
          aria-label="Comments filter"
          className="h-8 rounded-md border border-[color:var(--border-log)] bg-transparent px-2 text-sm"
        >
          <option>All Comments</option>
          <option>Only Unresolved</option>
          <option>Only Resolved</option>
          <option>Your Comments and Mentions</option>
        </select>
        <input
          aria-label="Search comments"
          placeholder="Search"
          className="h-8 flex-1 rounded-md border border-[color:var(--border-log)] bg-transparent px-2 text-sm"
        />
      </div>
      {comments.length === 0 ? (
        <p className="p-4 text-sm text-fg-tertiary">No comments yet</p>
      ) : (
        <ul data-testid="comment-list" className="flex flex-col gap-2">
          {comments.map((comment) => (
            <li
              key={comment.id}
              data-testid={`comment-${comment.id}`}
              className="rounded-md border border-[color:var(--border-log)] p-2 text-sm"
            >
              <div className="flex items-center justify-between gap-2 text-xs text-fg-tertiary">
                <span>{comment.path}</span>
                <span>
                  L{comment.startLine}–{comment.endLine}
                  {comment.resolvedAt ? " · Resolved" : ""}
                </span>
              </div>
              {comment.quote ? (
                <blockquote className="my-1 border-l-2 border-[color:var(--border-outline)] pl-2 font-mono text-xs text-fg-tertiary">
                  {comment.quote}
                </blockquote>
              ) : null}
              <p>{comment.body}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
