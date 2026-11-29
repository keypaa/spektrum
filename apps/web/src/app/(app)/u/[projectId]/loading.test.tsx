import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import EditorLoading from "./loading";

const markup = renderToStaticMarkup(<EditorLoading />);

describe("editor loading skeleton", () => {
  it("keeps the editor's three-column screen-height measurements", () => {
    // Mirror EditorClient's root grid, including the default CSS variable
    // values (442 px sidebar / 677 px preview), so streaming in the real
    // editor does not resize the page.
    expect(markup).toContain('data-testid="editor-loading"');
    expect(markup).toContain(
      "grid h-screen grid-cols-[var(--sidebar-width)_minmax(480px,1fr)_var(--right-pane-width)] overflow-hidden pr-4",
    );
    expect(markup).toContain("--sidebar-width:442px");
    expect(markup).toContain("--right-pane-width:677px");
  });

  it("renders sidebar, code and preview placeholders with themed tokens", () => {
    expect(markup).toContain("animate-pulse");
    expect(markup).toContain("bg-bg-sidepanel");
    expect(markup).toContain("bg-bg-code");
    expect(markup).toContain("min-h-0");
    // Never render the real editor (which mounts Monaco/Yjs) in a fallback.
    expect(markup).not.toContain('data-testid="editor-root"');
    expect(markup).not.toContain("editor-area-placeholder");
  });
});
