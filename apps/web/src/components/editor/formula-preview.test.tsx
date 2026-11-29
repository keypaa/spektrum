// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FormulaPreview, mathAtCursor, offsetAt } from "./formula-preview";

afterEach(cleanup);

describe("mathAtCursor", () => {
  it("extracts `\\[...\\]` and `$...$`", () => {
    const display = "Text before \\[\n  E = mc^2\n\\] then after";
    expect(mathAtCursor(display, display.indexOf("mc^2"))).toMatchObject({
      source: "\n  E = mc^2\n",
      displayMode: true,
    });

    const inline = "Use $x + y$ here";
    expect(mathAtCursor(inline, inline.indexOf("x + y"))).toMatchObject({
      source: "x + y",
      displayMode: false,
    });

    // Display math written as $$...$$ is still one span, not two empty ones.
    const dollars = "Let $$a^2 + b^2 = c^2$$ stand";
    expect(mathAtCursor(dollars, dollars.indexOf("a^2"))).toMatchObject({
      source: "a^2 + b^2 = c^2",
      displayMode: true,
    });
  });

  it("ignores plain text", () => {
    expect(mathAtCursor("just prose, no math", 5)).toBeNull();
    expect(mathAtCursor("a $ unmatched", 2)).toBeNull();
    const escaped = "The price is \\$5 today";
    expect(mathAtCursor(escaped, escaped.indexOf("5"))).toBeNull();
  });

  it("maps a 1-based Monaco position to a text offset", () => {
    const text = "first\nsecond\nthird";
    expect(offsetAt(text, 1, 1)).toBe(0);
    expect(offsetAt(text, 2, 1)).toBe(6);
    expect(offsetAt(text, 3, 3)).toBe(15);
  });
});

describe("FormulaPreview", () => {
  it("renders KaTeX markup for the source", () => {
    const { container } = render(
      <FormulaPreview source="E = mc^2" onClose={vi.fn()} />,
    );
    expect(screen.getByTestId("formula-preview")).toBeTruthy();
    expect(container.querySelector(".katex")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Close formula preview" }),
    ).toBeTruthy();
  });

  it("close button hides", async () => {
    function Host() {
      const [open, setOpen] = useState(true);
      return open ? (
        <FormulaPreview source="x + y" onClose={() => setOpen(false)} />
      ) : (
        <div data-testid="formula-closed" />
      );
    }
    render(<Host />);
    expect(screen.getByTestId("formula-preview")).toBeTruthy();

    await userEvent.click(
      screen.getByRole("button", { name: "Close formula preview" }),
    );

    expect(screen.queryByTestId("formula-preview")).toBeNull();
    expect(screen.getByTestId("formula-closed")).toBeTruthy();
  });

  it("shows an error fallback for invalid LaTeX", () => {
    render(<FormulaPreview source="\\frac{" onClose={vi.fn()} />);
    const fallback = screen.getByTestId("formula-error");
    expect(fallback.textContent).toContain("\\frac{");
    expect(document.querySelector(".katex")).toBeNull();
  });

  it("renders inline math without the display wrapper", () => {
    const { container } = render(
      <FormulaPreview source="x + y" displayMode={false} onClose={vi.fn()} />,
    );
    expect(container.querySelector(".katex")).toBeTruthy();
    expect(container.querySelector(".katex-display")).toBeNull();
  });

  it("renders display math with the display wrapper", () => {
    const { container } = render(
      <FormulaPreview source="x + y" displayMode onClose={vi.fn()} />,
    );
    expect(container.querySelector(".katex-display")).toBeTruthy();
  });
});
