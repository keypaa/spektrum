// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TeamChat, type TeamChatMessage } from "./team-chat";

afterEach(cleanup);

const MESSAGES: TeamChatMessage[] = [
  {
    id: "m1",
    authorName: "Ada Lovelace",
    authorColour: "#e0567b",
    body: "The introduction is ready.",
    createdAt: "2026-11-29T10:00:00.000Z",
  },
  {
    id: "m2",
    authorName: "Grace Hopper",
    authorColour: "#3b82f6",
    body: "I will compile the revision.",
    createdAt: "2026-11-29T10:01:00.000Z",
  },
];

function renderChat(overrides: Partial<React.ComponentProps<typeof TeamChat>> = {}) {
  const props = {
    messages: MESSAGES,
    canPost: true,
    busy: false,
    onSend: vi.fn(),
    ...overrides,
  };
  render(<TeamChat {...props} />);
  return props;
}

describe("TeamChat", () => {
  it("member sees messages and can post", async () => {
    const props = renderChat();
    expect(screen.getByTestId("team-chat")).toBeTruthy();
    expect(screen.getByTestId("team-message-m1").textContent).toContain("Ada Lovelace");
    expect(screen.getByTestId("team-message-m1").textContent).toContain("The introduction is ready.");
    expect(screen.getByTestId("team-message-m2").textContent).toContain("I will compile the revision.");
    // Names are paired with a stable colour chip, never user-controlled CSS.
    const avatar = screen.getAllByTestId("team-author-chip")[0]!;
    expect(avatar.style.backgroundColor).toBe("rgb(224, 86, 123)");

    const input = screen.getByLabelText("Message team");
    await userEvent.type(input, "Thanks!{Enter}");
    expect(props.onSend).toHaveBeenCalledWith("Thanks!");
    expect((input as HTMLInputElement).value).toBe("");
  });

  it("guest sees no composer", () => {
    renderChat({ canPost: false });
    expect(screen.queryByLabelText("Message team")).toBeNull();
    expect(screen.getByTestId("team-chat")).toBeTruthy();
    expect(screen.getByTestId("team-message-m1").textContent).toContain("Ada Lovelace");
  });
});
