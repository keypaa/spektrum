"use client";

// Shared PDF → source back-sync pipeline: subscribe to a (project-scoped)
// selection store, debounce, resolve via geometry/text, and hand the resulting
// ranges to the caller (the editor shell in production, a harness in tests).

import { useEffect, useRef } from "react";
import type { SyncTexMap } from "@spektrum/shared/compile";
import { subscribePdfTextSelections } from "./pdf-selection-store";
import {
  annotateSyncMap,
  linesForPdfSelection,
  type SourceLineRange,
} from "./use-sync-backward";

/** 160 ms matches the forward cursor → PDF debounce in editor-client. */
const SELECTION_DEBOUNCE_MS = 160;

export interface PdfBackSyncOptions {
  storeKey: string;
  map: SyncTexMap | null;
  /** Documents captured when `map` was fetched, so fallback text is not stale. */
  documents: () => ReadonlyArray<{ path: string; content: string | null }>;
  onRanges: (ranges: SourceLineRange[]) => void;
}

export function usePdfBackSync({
  storeKey,
  map,
  documents,
  onRanges,
}: PdfBackSyncOptions): void {
  const documentsRef = useRef(documents);
  documentsRef.current = documents;
  const onRangesRef = useRef(onRanges);
  onRangesRef.current = onRanges;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribePdfTextSelections(storeKey, (selections) => {
      if (timer) clearTimeout(timer);
      if (selections.length === 0) return;
      timer = setTimeout(() => {
        const annotated = map
          ? annotateSyncMap(map, documentsRef.current())
          : null;
        const ranges = selections.flatMap((selection) =>
          linesForPdfSelection(
            annotated,
            selection.page,
            selection.text,
            selection.geometry,
          ),
        );
        if (ranges.length > 0) onRangesRef.current(ranges);
      }, SELECTION_DEBOUNCE_MS);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [storeKey, map]);
}
