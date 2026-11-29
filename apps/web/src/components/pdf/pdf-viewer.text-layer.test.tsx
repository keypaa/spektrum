// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ containers: [] as HTMLElement[], numPages: 1 }));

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
    numPages: state.numPages,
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

function fakeRect(top: number, bottom: number): DOMRect {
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
  state.numPages = 1;
  window.getSelection()?.removeAllRanges();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private cb: IntersectionObserverCallback) {}
      observe(el: Element) {
        this.cb([{ target: el, isIntersecting: true } as IntersectionObserverEntry], this as never);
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

it("renders a PDF.js text layer over the canvas so the text is selectable", async () => {
  render(<PdfViewer pdfUrl="/render.pdf" revision="r1" zoom={1} />);

  await waitFor(() => expect(document.querySelector(".pdf-text-layer")).not.toBeNull());
  const layer = document.querySelector(".pdf-text-layer") as HTMLElement;
  expect(state.containers).toHaveLength(1);
  expect(layer.style.getPropertyValue("--total-scale-factor")).toBe("1");
});

it("publishes the selected text layer text with its page", async () => {
  const onTextSelect = vi.fn();
  render(
    <PdfViewer
      pdfUrl="/render.pdf"
      revision="r1"
      zoom={1}
      onTextSelect={onTextSelect}
    />,
  );

  await waitFor(() =>
    expect(document.querySelector(".pdf-text-layer")).not.toBeNull(),
  );
  const layer = document.querySelector(".pdf-text-layer") as HTMLElement;
  layer.appendChild(document.createTextNode("Hello world"));
  const range = document.createRange();
  range.selectNodeContents(layer);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);

  const page = document.querySelector('[data-page="1"]') as HTMLElement;
  fireEvent.mouseUp(page);
  expect(onTextSelect).toHaveBeenCalledWith(1, "Hello world", undefined);
});

it("publishes an empty selection so a stale highlight is cleared", async () => {
  const onTextSelect = vi.fn();
  render(
    <PdfViewer
      pdfUrl="/render.pdf"
      revision="r1"
      zoom={1}
      onTextSelect={onTextSelect}
    />,
  );
  await waitFor(() =>
    expect(document.querySelector(".pdf-text-layer")).not.toBeNull(),
  );
  const page = document.querySelector('[data-page="1"]') as HTMLElement;
  fireEvent.mouseUp(page);
  expect(onTextSelect).toHaveBeenCalledWith(1, "", undefined);
});

it("publishes one page-tagged selection per page a DOM range crosses", async () => {
  state.numPages = 2;
  const onTextSelect = vi.fn();
  render(
    <PdfViewer
      pdfUrl="/render.pdf"
      revision="r1"
      zoom={1}
      onTextSelect={onTextSelect}
    />,
  );
  await waitFor(() =>
    expect(document.querySelectorAll(".pdf-text-layer")).toHaveLength(2),
  );
  const layers = document.querySelectorAll(".pdf-text-layer");
  const first = document.createTextNode("First");
  const second = document.createTextNode("Second");
  layers[0]!.appendChild(first);
  layers[1]!.appendChild(second);

  const pages = document.querySelectorAll("[data-page]");
  (pages[0] as HTMLElement).getBoundingClientRect = () => fakeRect(0, 1000);
  (pages[1] as HTMLElement).getBoundingClientRect = () => fakeRect(1000, 2000);

  const range = document.createRange();
  range.setStart(first, 0);
  range.setEnd(second, 6);
  // jsdom has no layout; supply the rects a browser would compute for the
  // two highlighted runs, one on each page.
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [fakeRect(400, 410), fakeRect(1400, 1410)],
  });
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);

  fireEvent.mouseUp(document.querySelector('[data-testid="pdf-viewport"]')!);

  expect(onTextSelect).toHaveBeenCalledTimes(2);
  expect(onTextSelect).toHaveBeenCalledWith(
    1,
    "First",
    expect.objectContaining({ y: 0.405 }),
  );
  expect(onTextSelect).toHaveBeenCalledWith(
    2,
    "Second",
    expect.objectContaining({ y: 0.405 }),
  );
});

it("ignores a selection made outside the viewer", async () => {
  const onTextSelect = vi.fn();
  render(
    <PdfViewer
      pdfUrl="/render.pdf"
      revision="r1"
      zoom={1}
      onTextSelect={onTextSelect}
    />,
  );
  await waitFor(() =>
    expect(document.querySelector(".pdf-text-layer")).not.toBeNull(),
  );
  const outside = document.createElement("div");
  outside.textContent = "chat text";
  document.body.appendChild(outside);
  const range = document.createRange();
  range.selectNodeContents(outside);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);

  fireEvent.mouseUp(document.querySelector('[data-page="1"]')!);
  expect(onTextSelect).not.toHaveBeenCalled();
  outside.remove();
});
