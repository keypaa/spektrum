// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FeedbackDialog } from "./feedback-dialog";

function renderDialog(overrides: Partial<React.ComponentProps<typeof FeedbackDialog>> = {}) {
  return render(<FeedbackDialog open onOpenChange={vi.fn()} {...overrides} />);
}

function stubFetch(impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const fetchMock = vi.fn(impl);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("FeedbackDialog", () => {
  it("matches Prism's copy and offers two rating cards and an optional comment", () => {
    renderDialog();

    const dialog = screen.getByRole("dialog", { name: "Give feedback" });
    expect(dialog).toBeTruthy();
    expect(screen.getByText("Tell the Spektrum team what worked or what needs improvement.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Helpful" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Needs work" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Comment (optional)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send feedback" })).toBeTruthy();
  });

  it("renders nothing when closed", () => {
    renderDialog({ open: false });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps Send feedback inactive until a rating is chosen", async () => {
    const fetchMock = stubFetch(async () => new Response("{}", { status: 201 }));
    renderDialog();

    const send = screen.getByRole("button", { name: "Send feedback" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await userEvent.click(send);
    expect(fetchMock).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Needs work" }));
    expect(send.disabled).toBe(false);
  });

  it("posts the chosen rating and comment exactly once and shows success", async () => {
    const fetchMock = stubFetch(async () => new Response(JSON.stringify({ ok: true }), { status: 201 }));
    renderDialog();

    await userEvent.click(screen.getByRole("button", { name: "Helpful" }));
    await userEvent.type(
      screen.getByRole("textbox", { name: "Comment (optional)" }),
      "The editor is great",
    );
    await userEvent.click(screen.getByRole("button", { name: "Send feedback" }));

    expect(await screen.findByText("Thanks for helping improve Spektrum")).toBeTruthy();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("/api/feedback");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      rating: "helpful",
      comment: "The editor is great",
    });
  });

  it("shows an error when the POST fails", async () => {
    stubFetch(async () => new Response("{}", { status: 500 }));
    renderDialog();

    await userEvent.click(screen.getByRole("button", { name: "Needs work" }));
    await userEvent.click(screen.getByRole("button", { name: "Send feedback" }));

    expect(await screen.findByText("Failed to send feedback")).toBeTruthy();
  });

  it("shows an error when the network rejects", async () => {
    stubFetch(async () => {
      throw new Error("offline");
    });
    renderDialog();

    await userEvent.click(screen.getByRole("button", { name: "Helpful" }));
    await userEvent.click(screen.getByRole("button", { name: "Send feedback" }));

    expect(await screen.findByText("Failed to send feedback")).toBeTruthy();
  });
});
