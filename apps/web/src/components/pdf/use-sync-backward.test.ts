import { describe, expect, it } from "vitest";
import type { SyncTexMap } from "@spektrum/shared/compile";
import {
  annotateSyncMap,
  linesForPdfSelection,
  normalizeSelectionText,
} from "./use-sync-backward";

/**
 * A backward SyncTeX map whose anchors also carry the source line text. The
 * worker's map is deliberately text-free; `annotateSyncMap` fills this in from
 * the project documents before the lookup runs.
 */
function mapWithText(): SyncTexMap {
  return {
    forward: {},
    backward: [
      {
        page: 1,
        anchors: [
          { y: 0.1, path: "main.tex", line: 5, text: "\\section{Introduction}" },
          { y: 0.4, path: "main.tex", line: 12, text: "Hello   world" },
          { y: 0.7, path: "main.tex", line: 20, text: "A conclusion" },
        ],
      },
      {
        page: 2,
        anchors: [
          { y: 0.2, path: "refs.bib", line: 3, text: "Key to References" },
        ],
      },
    ],
  };
}

describe("normalizeSelectionText", () => {
  it("collapses whitespace runs and trims the edges", () => {
    expect(normalizeSelectionText("  Hello \n  world\t! ")).toBe("Hello world !");
    expect(normalizeSelectionText("\n\t")).toBe("");
  });
});

describe("linesForPdfSelection", () => {
  it("maps known selected text to source lines", () => {
    expect(linesForPdfSelection(mapWithText(), 1, "section{Introduction}")).toEqual([
      { path: "main.tex", line: 5 },
    ]);
    expect(linesForPdfSelection(mapWithText(), 2, "References")).toEqual([
      { path: "refs.bib", line: 3 },
    ]);
  });

  it("returns [] when no anchor matches the text", () => {
    expect(linesForPdfSelection(mapWithText(), 1, "quantum entanglement")).toEqual([]);
  });

  it("normalizes whitespace before matching", () => {
    expect(linesForPdfSelection(mapWithText(), 1, "  Hello \n world ")).toEqual([
      { path: "main.tex", line: 12 },
    ]);
  });

  it("returns [] for a page outside the map", () => {
    expect(linesForPdfSelection(mapWithText(), 3, "Hello world")).toEqual([]);
    expect(linesForPdfSelection(mapWithText(), 0, "Hello world")).toEqual([]);
  });

  it("returns [] when there is no map or no selection text", () => {
    expect(linesForPdfSelection(null, 1, "Hello world")).toEqual([]);
    expect(linesForPdfSelection(undefined, 1, "Hello world")).toEqual([]);
    expect(linesForPdfSelection(mapWithText(), 1, "   ")).toEqual([]);
  });

  it("maps a multi-line selection to every matching source line", () => {
    // A selection spanning "Hello world" and "A conclusion" on page 1 must
    // yield both ranges, not just the first anchor hit.
    const ranges = linesForPdfSelection(mapWithText(), 1, "Hello world A conclusion");
    expect(ranges).toEqual([
      { path: "main.tex", line: 12 },
      { path: "main.tex", line: 20 },
    ]);
  });

  it("ignores anchors that carry no source text", () => {
    const map = mapWithText();
    delete map.backward[0]!.anchors[1]!.text;
    expect(linesForPdfSelection(map, 1, "Hello world")).toEqual([]);
  });
});

describe("annotateSyncMap", () => {
  it("attaches 1-based source lines from the project documents", () => {
    const map: SyncTexMap = {
      forward: {},
      backward: [
        {
          page: 1,
          anchors: [
            { y: 0.2, path: "main.tex", line: 2 },
            { y: 0.5, path: "missing.tex", line: 9 },
          ],
        },
      ],
    };
    const annotated = annotateSyncMap(map, [
      { path: "main.tex", content: "first line\nsecond line\nthird line" },
    ]);
    expect(annotated.backward[0]!.anchors[0]!.text).toBe("second line");
    expect(annotated.backward[0]!.anchors[1]!.text).toBeUndefined();
    // The input map is never mutated.
    expect(map.backward[0]!.anchors[0]!.text).toBeUndefined();
  });
});


describe("linesForPdfSelection — geometry first", () => {
  const map = mapWithText();

  it("maps a selection by its page-relative y even when no text matches", () => {
    expect(
      linesForPdfSelection(map, 1, "unrelated prose", { y: 0.4, height: 0.01 }),
    ).toEqual([{ path: "main.tex", line: 12 }]);
  });

  it("maps every anchor inside a multi-line selection span", () => {
    const ranges = linesForPdfSelection(map, 1, "rendered prose", {
      y: 0.4,
      height: 0.7,
    });
    expect(ranges).toEqual([
      { path: "main.tex", line: 5 },
      { path: "main.tex", line: 12 },
      { path: "main.tex", line: 20 },
    ]);
  });

  it("falls back to the nearest anchor when a tiny selection lies between anchors", () => {
    expect(
      linesForPdfSelection(map, 1, "", { y: 0.6, height: 0.01 }),
    ).toEqual([{ path: "main.tex", line: 20 }]);
  });

  it("uses geometry even when anchors have no attached source text", () => {
    const bare: SyncTexMap = {
      forward: {},
      backward: [
        { page: 1, anchors: [{ y: 0.25, path: "main.tex", line: 8 }] },
      ],
    };
    expect(
      linesForPdfSelection(bare, 1, "", { y: 0.26, height: 0.01 }),
    ).toEqual([{ path: "main.tex", line: 8 }]);
  });

  it("returns [] for geometry on a page outside the map", () => {
    expect(
      linesForPdfSelection(map, 9, "anything", { y: 0.4, height: 0.01 }),
    ).toEqual([]);
  });
});

describe("linesForPdfSelection — text fallback guards", () => {
  it("ignores a too-short selection that would match everywhere", () => {
    expect(linesForPdfSelection(mapWithText(), 1, "a")).toEqual([]);
    expect(linesForPdfSelection(mapWithText(), 1, "on")).toEqual([]);
  });

  it("matches only on word boundaries, not inside a word", () => {
    expect(linesForPdfSelection(mapWithText(), 1, "tro")).toEqual([]);
    expect(linesForPdfSelection(mapWithText(), 1, "Hello")).toEqual([
      { path: "main.tex", line: 12 },
    ]);
  });
});
