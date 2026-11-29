// Room eligibility (design decision 21). A Yjs room exists only for text
// documents kept inline in `documents.content`. `DocumentSummary.kind` cannot
// tell an inline .tex from a blob-backed one, so callers must pass the full
// `DocumentRecord`.
//
// Brand-new files start with `content: null` and no `blobKey`: they are
// eligible, and the room seeds its Y.Text from `content ?? ""` (Task 8).

import type { DocumentRecord } from "./documents";

export function canUseRoom(doc: DocumentRecord): boolean {
  return doc.blobKey == null && ["tex", "bib", "csv", "other"].includes(doc.kind);
}
