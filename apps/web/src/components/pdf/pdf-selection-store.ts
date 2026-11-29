// Tiny external store that carries PDF text-layer selections from the viewer
// to the editor shell. One selection is kept per page so a drag across pages
// highlights every mapped range; an empty selection clears all of them.

export interface PdfTextSelection {
  page: number;
  text: string;
}

type Listener = (selections: PdfTextSelection[]) => void;

let current: PdfTextSelection[] = [];
const listeners = new Set<Listener>();

export function getPdfTextSelections(): PdfTextSelection[] {
  return current;
}

/** Publish a selection, replacing any earlier one on the same page. `null`
 * clears every page (a click with no text in the text layer). */
export function setPdfTextSelection(next: PdfTextSelection | null): void {
  current = next
    ? [...current.filter((selection) => selection.page !== next.page), next]
    : [];
  for (const listener of listeners) listener(current);
}

export function subscribePdfTextSelections(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
