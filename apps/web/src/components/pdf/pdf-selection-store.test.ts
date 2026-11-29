import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearPdfSelectionStores,
  getPdfTextSelections,
  setPdfTextSelection,
  subscribePdfTextSelections,
} from "./pdf-selection-store";

beforeEach(() => clearPdfSelectionStores());

describe("pdf selection store", () => {
  it("starts empty and notifies subscribers", () => {
    const listener = vi.fn();
    const unsubscribe = subscribePdfTextSelections("p1", listener);
    setPdfTextSelection("p1", { page: 1, text: "Hello" });
    expect(getPdfTextSelections("p1")).toEqual([{ page: 1, text: "Hello" }]);
    expect(listener).toHaveBeenCalledWith([{ page: 1, text: "Hello" }]);
    unsubscribe();
    setPdfTextSelection("p1", { page: 1, text: "ignored" });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("upserts by page so a multi-page selection keeps every page", () => {
    setPdfTextSelection("p1", { page: 1, text: "Hello" });
    setPdfTextSelection("p1", { page: 2, text: "References" });
    expect(getPdfTextSelections("p1")).toEqual([
      { page: 1, text: "Hello" },
      { page: 2, text: "References" },
    ]);
    setPdfTextSelection("p1", { page: 1, text: "Hello again" });
    expect(getPdfTextSelections("p1")).toEqual([
      { page: 2, text: "References" },
      { page: 1, text: "Hello again" },
    ]);
  });

  it("clears every page on an empty selection", () => {
    setPdfTextSelection("p1", { page: 1, text: "Hello" });
    setPdfTextSelection("p1", { page: 2, text: "References" });
    setPdfTextSelection("p1", null);
    expect(getPdfTextSelections("p1")).toEqual([]);
  });

  it("scopes selections and listeners per editor key", () => {
    const other = vi.fn();
    subscribePdfTextSelections("p2", other);
    setPdfTextSelection("p1", { page: 1, text: "project one" });
    expect(getPdfTextSelections("p2")).toEqual([]);
    expect(other).not.toHaveBeenCalled();
  });
});
