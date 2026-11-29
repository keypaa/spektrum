// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/settings/settings-modal-host", () => ({
  useSettingsModal: () => ({ open: vi.fn(), close: vi.fn() }),
}));

import { Composer } from "./composer";

const chat = {
  projectId: "p1",
  threadId: "existing-thread",
  parts: [],
  status: "idle" as const,
  error: null,
  imageRejected: false,
  sessionEpoch: 0,
  send: vi.fn(),
  loadThread: vi.fn(),
  reset: vi.fn(),
  setDiffStatus: vi.fn(),
  stop: vi.fn(),
  retry: vi.fn(),
  rerun: vi.fn(),
};

afterEach(cleanup);

describe("Composer preset prompt", () => {
  it("preset prompt fills and focuses the composer input", () => {
    render(
      <Composer
        chat={chat}
        aiEnabled
        onReview={vi.fn()}
        onUploadFiles={vi.fn()}
        onReviewDiff={vi.fn()}
        presetPrompt={{ text: "Explain this LaTeX block", token: 1 }}
      />,
    );
    const input = screen.getByRole("textbox", { name: "Ask anything" }) as HTMLTextAreaElement;
    expect(input.value).toBe("Explain this LaTeX block");
    expect(document.activeElement).toBe(input);
  });
});
