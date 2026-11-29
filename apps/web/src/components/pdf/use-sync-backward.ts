// SyncTeX backward sync for a PDF *text selection* (Plan 3). The double-click
// hook (`use-sync-jump`) resolves a click by y fraction; a drag selection has
// no single point, so instead we match its text against the source line text
// attached to the page's backward anchors.
//
// The worker's map is deliberately text-free, so the web client annotates it
// from the project documents (`annotateSyncMap`) before calling
// `linesForPdfSelection`. A map with no text, an unknown page or an unknown
// selection is a no-op: this function never throws.

import type { SyncTexMap } from "@spektrum/shared/compile";

export interface SourceLineRange {
  path: string;
  line: number;
}

/** Collapse every whitespace run to one space and trim the edges. */
export function normalizeSelectionText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Attach the (1-based) source line text from `documents` to each backward
 * anchor. Returns a new map; the compiled map is never mutated. Anchors whose
 * document or line is missing are left without text and are ignored later.
 */
export function annotateSyncMap(
  map: SyncTexMap,
  documents: ReadonlyArray<{ path: string; content: string | null }>,
): SyncTexMap {
  const linesByPath = new Map<string, string[]>();
  for (const doc of documents) {
    if (doc.content == null) continue;
    linesByPath.set(doc.path, doc.content.split(/\r?\n/));
  }
  return {
    forward: map.forward,
    backward: map.backward.map((entry) => ({
      ...entry,
      anchors: entry.anchors.map((anchor) => {
        const line = linesByPath.get(anchor.path)?.[anchor.line - 1];
        return line === undefined ? { ...anchor } : { ...anchor, text: line };
      }),
    })),
  };
}

/**
 * Every source line on `page` whose text overlaps the selected text. A
 * multi-line selection maps to every matching anchor; results are deduped by
 * (path, line) and kept in anchor (top-to-bottom) order.
 */
export function linesForPdfSelection(
  map: SyncTexMap | null | undefined,
  page: number,
  text: string,
): SourceLineRange[] {
  if (!map) return [];
  const pageEntry = map.backward.find((entry) => entry.page === page);
  if (!pageEntry) return [];
  const query = normalizeSelectionText(text);
  if (query === "") return [];

  const ranges: SourceLineRange[] = [];
  const seen = new Set<string>();
  for (const anchor of pageEntry.anchors) {
    if (!anchor.text) continue;
    const candidate = normalizeSelectionText(anchor.text);
    if (candidate === "") continue;
    if (!candidate.includes(query) && !query.includes(candidate)) continue;
    const key = `${anchor.path}:${anchor.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ranges.push({ path: anchor.path, line: anchor.line });
  }
  return ranges;
}
