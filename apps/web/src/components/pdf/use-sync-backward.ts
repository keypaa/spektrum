// SyncTeX backward sync for a PDF *text selection* (Plan 3). The double-click
// hook (`use-sync-jump`) resolves a click by y fraction; a drag selection has
// no single point, so the viewer reports a page-relative y span. Geometry is
// the primary lookup (it matches the worker's bare SyncTeX map); whitespace
// normalised text is only a fallback for older callers with no geometry.
//
// A missing map, page, geometry or text match is a no-op: never throws.

import type { SyncTexMap } from "@spektrum/shared/compile";
import { nearestAnchor } from "./use-sync-jump";

export interface SourceLineRange {
  path: string;
  line: number;
}

/** Page-relative selection extent; `y` is the centre, `height` the span. */
export interface PdfSelectionGeometry {
  y: number;
  height?: number | undefined;
}

/** Collapse every whitespace run to one space and trim the edges. */
export function normalizeSelectionText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Attach the (1-based) source line text from `documents` to each backward
 * anchor. Returns a new map; the compiled map is never mutated. Anchors whose
 * document or line is missing are left without text and are ignored by the
 * text fallback. Geometry does not need this annotation at all.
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

const MIN_FALLBACK_CHARS = 4;

/** Substring match that cannot land inside a larger word. */
function boundaryMatch(haystack: string, needle: string): boolean {
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) return false;
    const before = at === 0 ? " " : haystack[at - 1]!;
    const after = haystack[at + needle.length] ?? " ";
    if (!/\w/.test(before) && !/\w/.test(after)) return true;
    from = at + 1;
  }
}

/**
 * Every source line on `page` selected by the user. Geometry uses the same
 * `nearestAnchor` helper as the double-click jump: all anchors inside the
 * vertical span (so a multi-line drag maps to every range), or the nearest
 * anchor when the span is too small to contain one. Text is a guarded
 * fallback only. Results are deduped and kept in top-to-bottom anchor order.
 */
export function linesForPdfSelection(
  map: SyncTexMap | null | undefined,
  page: number,
  text: string,
  geometry?: PdfSelectionGeometry,
): SourceLineRange[] {
  if (!map) return [];
  const pageEntry = map.backward.find((entry) => entry.page === page);
  if (!pageEntry || pageEntry.anchors.length === 0) return [];

  const ranges: SourceLineRange[] = [];
  const seen = new Set<string>();
  const add = (path: string, line: number) => {
    const key = `${path}:${line}`;
    if (seen.has(key)) return;
    seen.add(key);
    ranges.push({ path, line });
  };

  if (geometry && Number.isFinite(geometry.y)) {
    const half = Math.max(0, geometry.height ?? 0) / 2;
    const from = geometry.y - half;
    const to = geometry.y + half;
    const inside = pageEntry.anchors.filter(
      (anchor) => anchor.y >= from && anchor.y <= to,
    );
    if (inside.length > 0) {
      for (const anchor of inside) add(anchor.path, anchor.line);
      return ranges;
    }
    const nearest = nearestAnchor(pageEntry.anchors, geometry.y);
    if (nearest) {
      add(nearest.path, nearest.line);
      return ranges;
    }
  }

  const query = normalizeSelectionText(text);
  if (query.length < MIN_FALLBACK_CHARS) return ranges;
  for (const anchor of pageEntry.anchors) {
    if (!anchor.text) continue;
    const candidate = normalizeSelectionText(anchor.text);
    if (candidate === "") continue;
    if (!boundaryMatch(candidate, query) && !boundaryMatch(query, candidate))
      continue;
    add(anchor.path, anchor.line);
  }
  return ranges;
}
