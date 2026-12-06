// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EDIT_SELECTION_PROMPT,
  INLINE_MENU_ITEMS,
  InlineAiMenu,
  PROOFREAD_PROMPT,
} from "./inline-ai-menu";

const selection = { path: "main.tex", startLine: 4, endLine: 9 };

function actions() {
  return {
    onProofread: vi.fn(),
    onComment: vi.fn(),
    onMoveTo: vi.fn(),
    onEdit: vi.fn(),
    prompt: "",
    onPromptChange: vi.fn(),
    onSend: vi.fn(),
    onClose: vi.fn(),
  };
}

afterEach(cleanup);

describe("InlineAiMenu", () => {
  it("menu has exactly 4 items", async () => {
    const callbacks = actions();
    render(<InlineAiMenu selection={selection} {...callbacks} />);

    const items = screen.getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Proofread",
      "Comment",
      "Move to file",
      "Edit with AI",
    ]);
    // The first three rows carry a single label icon; Edit with AI has an
    // extra arrow affordance (asserted in its own test).
    for (const item of items.slice(0, 3)) {
      expect(item.querySelectorAll("svg")).toHaveLength(1);
    }
    expect(items[3]!.querySelectorAll("svg").length).toBeGreaterThanOrEqual(1);
    await userEvent.click(screen.getByRole("menuitem", { name: "Proofread" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Comment" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Move to file" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit with AI" }));
    expect(callbacks.onProofread).toHaveBeenCalledTimes(1);
    expect(callbacks.onComment).toHaveBeenCalledTimes(1);
    expect(callbacks.onMoveTo).toHaveBeenCalledTimes(1);
    expect(callbacks.onEdit).toHaveBeenCalledTimes(1);
  });

  it("each disabled without selection", () => {
    render(<InlineAiMenu selection={null} {...actions()} />);
    for (const label of ["Proofread", "Comment", "Move to file", "Edit with AI"]) {
      expect(
        (screen.getByRole("menuitem", { name: label }) as HTMLButtonElement).disabled,
      ).toBe(true);
    }
  });

  it("uses distinct preset prompts for proofreading and editing", () => {
    expect(PROOFREAD_PROMPT).toMatch(/proofread/i);
    expect(EDIT_SELECTION_PROMPT).toMatch(/edit/i);
    expect(EDIT_SELECTION_PROMPT).not.toBe(PROOFREAD_PROMPT);
  });

  it("renders the inline prompt row with no embedded hint", () => {
    const { rerender } = render(<InlineAiMenu selection={null} {...actions()} />);
    expect(screen.getByTestId("inline-ai-prompt")).toBeTruthy();
    expect(screen.queryByTestId("inline-ai-hint")).toBeNull();
    for (const label of INLINE_MENU_ITEMS) {
      expect(
        (screen.getByRole("menuitem", { name: label }) as HTMLButtonElement).disabled,
      ).toBe(true);
    }

    rerender(<InlineAiMenu selection={selection} {...actions()} />);
    expect(screen.queryByTestId("inline-ai-hint")).toBeNull();
    for (const label of INLINE_MENU_ITEMS) {
      expect(
        (screen.getByRole("menuitem", { name: label }) as HTMLButtonElement).disabled,
      ).toBe(false);
    }
  });

  it("popup has no embedded hint and uses a vertical card", () => {
    render(<InlineAiMenu selection={selection} {...actions()} />);
    expect(screen.queryByTestId("inline-ai-hint")).toBeNull();
    expect(screen.getByTestId("inline-ai-menu").className).toContain("flex-col");
  });

  it("Edit with AI row has a separate arrow affordance", () => {
    render(<InlineAiMenu selection={selection} {...actions()} />);
    const item = screen.getByRole("menuitem", { name: "Edit with AI" });
    const svgs = item.querySelectorAll("svg");
    expect(svgs).toHaveLength(2);
    expect([...svgs].some((svg) => svg.innerHTML.includes("M8 13V3"))).toBe(true);
  });

  it("Enter sends the trimmed prompt; Shift+Enter does not", () => {
    const callbacks = actions();
    render(<InlineAiMenu selection={selection} {...callbacks} prompt="  fix this  " />);
    const input = screen.getByTestId("inline-ai-prompt");

    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(callbacks.onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(callbacks.onSend).toHaveBeenCalledTimes(1);
    expect(callbacks.onSend).toHaveBeenCalledWith("fix this");

    fireEvent.click(screen.getByRole("button", { name: "Send inline prompt" }));
    expect(callbacks.onSend).toHaveBeenCalledTimes(2);
    expect(callbacks.onSend).toHaveBeenLastCalledWith("fix this");
  });

  it("Enter during IME composition does not send", () => {
    const callbacks = actions();
    render(<InlineAiMenu selection={selection} {...callbacks} prompt="  fix this  " />);
    const input = screen.getByTestId("inline-ai-prompt");

    const composing = createEvent.keyDown(input, { key: "Enter" });
    Object.defineProperty(composing, "isComposing", { value: true });
    fireEvent(input, composing);
    expect(callbacks.onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(callbacks.onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(callbacks.onSend).toHaveBeenCalledWith("fix this");
  });

  it("empty prompt cannot be sent and Escape closes", () => {
    const callbacks = actions();
    render(<InlineAiMenu selection={selection} {...callbacks} prompt="" />);
    const input = screen.getByTestId("inline-ai-prompt");

    expect(
      (screen.getByRole("button", { name: "Send inline prompt" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(callbacks.onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(callbacks.onClose).toHaveBeenCalledTimes(1);
  });
});
