import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getPdfTextSelections,
  setPdfTextSelection,
  subscribePdfTextSelections,
} from "./pdf-selection-store";

beforeEach(() => setPdfTextSelection(null));

describe("pdf selection store", () => {
  it("starts empty and notifies subscribers", () => {
    const listener = vi.fn();
    const unsubscribe = subscribePdfTextSelections(listener);
    setPdfTextSelection({ page: 1, text: "Hello" });
    expect(getPdfTextSelections()).toEqual([{ page: 1, text: "Hello" }]);
    expect(listener).toHaveBeenCalledWith([{ page: 1, text: "Hello" }]);
    unsubscribe();
    setPdfTextSelection({ page: 1, text: "ignored" });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("upserts by page so a multi-page selection keeps every page", () => {
    setPdfTextSelection({ page: 1, text: "Hello" });
    setPdfTextSelection({ page: 2, text: "References" });
    expect(getPdfTextSelections()).toEqual([
      { page: 1, text: "Hello" },
      { page: 2, text: "References" },
    ]);
    setPdfTextSelection({ page: 1, text: "Hello again" });
    expect(getPdfTextSelections()).toEqual([
      { page: 2, text: "References" },
      { page: 1, text: "Hello again" },
    ]);
  });

  it("clears every page on an empty selection", () => {
    setPdfTextSelection({ page: 1, text: "Hello" });
    setPdfTextSelection({ page: 2, text: "References" });
    setPdfTextSelection(null);
    expect(getPdfTextSelections()).toEqual([]);
  });
});
