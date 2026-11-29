// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EDIT_SELECTION_PROMPT,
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
});
