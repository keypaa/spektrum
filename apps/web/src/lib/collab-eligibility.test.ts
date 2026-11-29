import { describe, expect, it } from "vitest";
import type { DocumentRecord } from "./documents";
import { canUseRoom } from "./collab-eligibility";

function doc(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return {
    id: "d1",
    path: "main.tex",
    kind: "tex",
    updatedAt: "2026-11-29T00:00:00.000Z",
    content: null,
    blobKey: null,
    ...overrides,
  };
}

describe("canUseRoom", () => {
  it("new file with null content and null blobKey is eligible", () => {
    // createDocument inserts content: null and no blobKey column value at all;
    // listDocumentRecords reads blobKey back as null. Both are fresh files and
    // must be able to get a room — Task 8 seeds Y.Text from content ?? "".
    expect(canUseRoom(doc())).toBe(true);
    expect(
      canUseRoom({
        id: "d2",
        path: "notes.tex",
        kind: "tex",
        updatedAt: "2026-11-29T00:00:00.000Z",
        content: null,
      }),
    ).toBe(true);
  });

  it("blob-backed .tex is not eligible", () => {
    // A document that was too large (or binary) to inline lives in the uploads
    // bucket. Its kind says .tex, but DocumentSummary.kind cannot tell it apart
    // from an inline file — only the full record can.
    expect(canUseRoom(doc({ blobKey: "p1/main.tex", content: null }))).toBe(false);
    expect(canUseRoom(doc({ blobKey: "p1/main.tex", content: "inline?" }))).toBe(
      false,
    );
  });

  it("image document is not eligible", () => {
    expect(
      canUseRoom(
        doc({ path: "paper.pdf", kind: "img", content: null, blobKey: "p1/paper.pdf" }),
      ),
    ).toBe(false);
    // Even a hypothetical inline image row is binary: no text room.
    expect(canUseRoom(doc({ path: "a.png", kind: "img", blobKey: null }))).toBe(false);
  });

  it("allows the inline text kinds only", () => {
    for (const kind of ["tex", "bib", "csv", "other"] as const) {
      expect(canUseRoom(doc({ kind, content: "hello", blobKey: null }))).toBe(true);
      expect(canUseRoom(doc({ kind, content: null, blobKey: "p1/blob" }))).toBe(
        false,
      );
    }
  });
});
