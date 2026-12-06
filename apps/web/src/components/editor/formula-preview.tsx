"use client";

// Floating KaTeX preview (design §Decision 4). The shell asks `mathAtCursor`
// on each (debounced) cursor event and mounts this card only while the caret
// sits inside a math span; the close button lets the user dismiss it until the
// next move.

import { useMemo } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";

export interface MathSpan {
  /** The math expression, without its delimiters. */
  source: string;
  /** Character offsets of the full span, delimiters included. */
  start: number;
  end: number;
  displayMode: boolean;
}

/** Convert a 1-based Monaco line/column into a 0-based text offset. */
export function offsetAt(
  text: string,
  lineNumber: number,
  column: number,
): number {
  const lines = text.split("\n");
  let offset = 0;
  for (let index = 0; index < Math.min(lineNumber - 1, lines.length); index++) {
    offset += lines[index]!.length + 1;
  }
  return offset + Math.max(0, column - 1);
}

export function mathAtCursor(text: string, offset: number): MathSpan | null {
  const spans: MathSpan[] = [];

  // \[ ... \] — display math.
  for (const match of text.matchAll(/\\\[([\s\S]*?)\\\]/g)) {
    const start = match.index ?? 0;
    spans.push({
      source: match[1] ?? "",
      start,
      end: start + match[0].length,
      displayMode: true,
    });
  }

  // $...$ and $$...$$ — skip escaped characters so `\$5` is never a delimiter
  // and inline math never swallows a newline looking for a closing dollar.
  let index = 0;
  while (index < text.length) {
    if (text[index] === "\\") {
      index += 2;
      continue;
    }
    if (text[index] !== "$") {
      index++;
      continue;
    }
    const displayMode = text[index + 1] === "$";
    const delimiter = displayMode ? "$$" : "$";
    const start = index + delimiter.length;
    let end = start;
    while (end < text.length) {
      if (text[end] === "\\") {
        end += 2;
        continue;
      }
      if (!displayMode && text[end] === "\n") break;
      if (text.startsWith(delimiter, end)) break;
      end++;
    }
    if (end < text.length) {
      spans.push({
        source: text.slice(start, end),
        start: index,
        end: end + delimiter.length,
        displayMode,
      });
      index = end + delimiter.length;
      continue;
    }
    index++;
  }

  // Prefer the outer span when a display block contains inline `$...$`.
  return (
    spans
      .filter((span) => offset > span.start && offset < span.end)
      .sort((a, b) => b.end - b.start - (a.end - a.start))[0] ?? null
  );
}

function escapeHtml(value: string): string {
  const escapes: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return value.replace(/[&<>"']/g, (char) => escapes[char] ?? char);
}

function renderMath(source: string, displayMode: boolean): string {
  try {
    return katex.renderToString(source, {
      throwOnError: true,
      displayMode,
    });
  } catch {
    // Malformed input must never break the editor shell: show the raw source
    // (escaped) so the user can fix it in place.
    return `<code data-testid="formula-error" class="font-mono text-fg-error">${escapeHtml(source)}</code>`;
  }
}

export interface FormulaPreviewProps {
  source: string;
  onClose(): void;
  /** Passed through from `mathAtCursor`; inline `$...$` renders inline. */
  displayMode?: boolean;
}

export function FormulaPreview({
  source,
  onClose,
  displayMode = true,
}: FormulaPreviewProps) {
  const html = useMemo(
    () => renderMath(source, displayMode),
    [source, displayMode],
  );
  return (
    <div
      data-testid="formula-preview"
      className="relative w-max max-w-full rounded-lg border border-border-code bg-bg-sidepanel/95 p-3 pr-8 text-fg-primary shadow-xl backdrop-blur"
    >
      <div dangerouslySetInnerHTML={{ __html: html }} />
      <button
        type="button"
        aria-label="Close formula preview"
        onClick={onClose}
        className="absolute right-1 top-1 rounded px-1.5 text-sm text-fg-tertiary hover:text-fg-default"
      >
        ×
      </button>
    </div>
  );
}
