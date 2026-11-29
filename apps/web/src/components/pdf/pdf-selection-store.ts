// Tiny external store that carries PDF text-layer selections from the viewer
// to the editor shell. Stores are keyed by editor/project, so two mounted
// editors never share selections. One selection is kept per page so a drag
// across pages highlights every mapped range; an empty selection clears all.

import type { PdfSelectionGeometry } from "./use-sync-backward";

export interface PdfTextSelection {
  page: number;
  text: string;
  geometry?: PdfSelectionGeometry | undefined;
}

type Listener = (selections: PdfTextSelection[]) => void;

interface Store {
  current: PdfTextSelection[];
  listeners: Set<Listener>;
}

const stores = new Map<string, Store>();

function storeFor(key: string): Store {
  let store = stores.get(key);
  if (!store) {
    store = { current: [], listeners: new Set() };
    stores.set(key, store);
  }
  return store;
}

export function getPdfTextSelections(key: string): PdfTextSelection[] {
  return storeFor(key).current;
}

/** Publish a selection, replacing any earlier one on the same page. `null`
 * clears every page (a click with no text in the text layer). */
export function setPdfTextSelection(
  key: string,
  next: PdfTextSelection | null,
): void {
  const store = storeFor(key);
  store.current = next
    ? [...store.current.filter((s) => s.page !== next.page), next]
    : [];
  for (const listener of store.listeners) listener(store.current);
}

export function subscribePdfTextSelections(
  key: string,
  listener: Listener,
): () => void {
  const store = storeFor(key);
  store.listeners.add(listener);
  return () => {
    store.listeners.delete(listener);
  };
}

/** Test-only teardown so selections do not leak between cases. */
export function clearPdfSelectionStores(): void {
  stores.clear();
}
