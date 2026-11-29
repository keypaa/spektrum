// @vitest-environment jsdom
// Full chain: real text-layer DOM Range -> mouseUp -> viewer page attribution
// -> selection store -> debounce -> geometry lookup -> editor highlight ranges.
import { useState } from "react";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SyncTexMap } from "@spektrum/shared/compile";
import {
  clearPdfSelectionStores,
  setPdfTextSelection,
} from "./pdf-selection-store";
import type { SourceLineRange } from "./use-sync-backward";
import { usePdfBackSync } from "./use-pdf-back-sync";

const state = vi.hoisted(() => ({ containers: [] as HTMLElement[] }));

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  TextLayer: class {
    constructor(opts: { container: HTMLElement }) {
      state.containers.push(opts.container);
    }
    render() {
      return Promise.resolve();
    }
    cancel() {}
  },
}));

vi.mock("./use-pdf-document", () => ({
  loadPdfDocument: vi.fn(async () => ({
    numPages: 2,
    getPage: async () => ({
      getViewport: ({ scale }: { scale: number }) => ({
        width: 595 * scale,
        height: 842 * scale,
        scale,
        rawDims: { pageWidth: 595, pageHeight: 842, pageX: 0, pageY: 0 },
      }),
      getTextContent: async () => ({ items: [{ str: "hello" }], styles: {} }),
      render: () => ({ promise: Promise.resolve(), cancel() {} }),
    }),
    cleanup: async () => undefined,
  })),
}));

import { PdfViewer } from "./pdf-viewer";

const map: SyncTexMap = {
  forward: {},
  backward: [
    {
      page: 1,
      // No `text` — geometry must work with the worker's bare map.
      anchors: [{ y: 0.405, path: "main.tex", line: 3 }],
    },
    {
      page: 2,
      anchors: [{ y: 0.405, path: "main.tex", line: 7 }],
    },
  ],
};

const KEY = "integration-project";

function Harness(): React.ReactElement {
  const [ranges, setRanges] = useState<SourceLineRange[]>([]);
  usePdfBackSync({
    storeKey: KEY,
    map,
    documents: () => [
      {
        path: "main.tex",
        content: "one\ntwo\nthree\nfour\nfive\nsix\nseven",
      },
    ],
    onRanges: setRanges,
  });
  return (
    <>
      <PdfViewer
        pdfUrl="/render.pdf"
        revision="r1"
        zoom={1}
        onTextSelect={(page, text, geometry) =>
          setPdfTextSelection(KEY, text ? { page, text, geometry } : null)
        }
      />
      <div data-testid="ranges">{JSON.stringify(ranges)}</div>
    </>
  );
}

function rect(top: number, bottom: number): DOMRect {
  return {
    top,
    bottom,
    left: 0,
    right: 600,
    width: 600,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

beforeEach(() => {
  state.containers = [];
  clearPdfSelectionStores();
  window.getSelection()?.removeAllRanges();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private cb: IntersectionObserverCallback) {}
      observe(el: Element) {
        this.cb(
          [{ target: el, isIntersecting: true } as IntersectionObserverEntry],
          this as never,
        );
      }
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (Range.prototype as unknown as { getClientRects?: unknown })
    .getClientRects;
  window.getSelection()?.removeAllRanges();
});

it("highlights every mapped line from a real two-page text selection", async () => {
  render(<Harness />);
  await waitFor(() =>
    expect(document.querySelectorAll(".pdf-text-layer")).toHaveLength(2),
  );
  const layers = document.querySelectorAll(".pdf-text-layer");
  const first = document.createTextNode("First");
  const second = document.createTextNode("Second");
  layers[0]!.appendChild(first);
  layers[1]!.appendChild(second);

  const pages = document.querySelectorAll("[data-page]");
  (pages[0] as HTMLElement).getBoundingClientRect = () => rect(0, 1000);
  (pages[1] as HTMLElement).getBoundingClientRect = () => rect(1000, 2000);

  const range = document.createRange();
  range.setStart(first, 0);
  range.setEnd(second, 6);
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [rect(400, 410), rect(1400, 1410)],
  });
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);

  fireEvent.mouseUp(document.querySelector('[data-testid="pdf-viewport"]')!);

  await waitFor(() => {
    const ranges = JSON.parse(
      document.querySelector('[data-testid="ranges"]')!.textContent ?? "[]",
    ) as SourceLineRange[];
    expect(ranges).toEqual([
      { path: "main.tex", line: 3 },
      { path: "main.tex", line: 7 },
    ]);
  });
});
