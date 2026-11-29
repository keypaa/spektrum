// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShareDialog } from "./share-dialog";

type SharingState = {
  people: Array<{ userId: string; name: string; email: string; role: string }>;
  invites: Array<{
    id: string;
    email: string;
    role: string;
    expiresAt: string;
    createdAt: string;
  }>;
  generalAccess: "invited" | "link";
  canManage: boolean;
  link?: string | null;
};

const OWNER_STATE: SharingState = {
  people: [
    { userId: "u1", name: "Ada Lovelace", email: "ada@example.com", role: "owner" },
    { userId: "u2", name: "Grace Hopper", email: "grace@example.com", role: "editor" },
  ],
  invites: [
    {
      id: "i1",
      email: "pending@example.com",
      role: "viewer",
      expiresAt: "2026-12-06T00:00:00.000Z",
      createdAt: "2026-11-29T00:00:00.000Z",
    },
  ],
  generalAccess: "invited",
  canManage: true,
};

const harness = () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/sharing") && !init?.method) {
      return new Response(JSON.stringify(OWNER_STATE), { status: 200 });
    }
    if (url.endsWith("/invites") && init?.method === "POST") {
      return new Response(
        JSON.stringify({
          invite: {
            id: "i2",
            email: "new@example.com",
            role: "editor",
            expiresAt: "2026-12-06T00:00:00.000Z",
            createdAt: "2026-11-29T00:00:00.000Z",
          },
          url: "/join/token",
        }),
        { status: 201 },
      );
    }
    if (url.endsWith("/sharing") && init?.method === "PATCH") {
      return new Response(
        JSON.stringify({ generalAccess: "link", link: "/share/secret-token" }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return { fetchMock, writeText };
};

function renderDialog(overrides: Partial<React.ComponentProps<typeof ShareDialog>> = {}) {
  return render(
    <ShareDialog
      open
      projectId="p1"
      projectName="New Project"
      canManage
      onClose={vi.fn()}
      {...overrides}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ShareDialog", () => {
  it('titles the dialog Share "New Project"', () => {
    renderDialog();
    expect(screen.getByRole("dialog", { name: 'Share "New Project"' })).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: 'Share "New Project"' }),
    ).toBeTruthy();
  });

  it("keeps Invite disabled until a valid email is entered", async () => {
    renderDialog();
    const invite = screen.getByRole("button", { name: "Invite" });
    expect((invite as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByRole("textbox", { name: "Email" }), "not-an-email");
    expect((invite as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(
      screen.getByRole("textbox", { name: "Email" }),
      "@example.com",
    );
    expect((invite as HTMLButtonElement).disabled).toBe(false);
  });

  it("lists members and pending invitations under People with access", async () => {
    harness();
    renderDialog();
    expect(await screen.findByText("grace@example.com")).toBeTruthy();
    expect(screen.getByText("ada@example.com")).toBeTruthy();
    expect(screen.getByText("pending@example.com")).toBeTruthy();
    expect(screen.getByText("Pending")).toBeTruthy();
    expect(screen.getByText("People with access")).toBeTruthy();
  });

  it("offers exactly Only invited users and Anyone with the link", () => {
    renderDialog();
    const select = screen.getByRole("combobox", { name: "General access" });
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual(["Only invited users", "Anyone with the link"]);
    expect((select as HTMLSelectElement).value).toBe("invited");
  });

  it("copies the plain /u/<projectId> URL in invited-only mode", async () => {
    const { writeText } = harness();
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}/u/p1`,
      );
    });
  });

  it("shows the Copied! toast after copying", async () => {
    harness();
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(await screen.findByText("Copied!")).toBeTruthy();
  });

  it("does not claim Copied! when the clipboard write fails", async () => {
    const { writeText } = harness();
    writeText.mockRejectedValueOnce(new Error("permission denied"));
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(await screen.findByText("Could not copy link")).toBeTruthy();
    expect(screen.queryByText("Copied!")).toBeNull();
  });

  it("never exposes the owner-only link in a non-owner response", async () => {
    const { writeText } = harness();
    // Editors get people/invites but no `link`, even when link mode is on.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const state: SharingState = {
          ...OWNER_STATE,
          generalAccess: "link",
          canManage: false,
        };
        delete state.link;
        return new Response(JSON.stringify(state), { status: 200 });
      }),
    );
    renderDialog({ canManage: false });

    expect(await screen.findByText("grace@example.com")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Invite" }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/u/p1`);
    });
    expect(writeText.mock.calls.flat().join(" ")).not.toContain("/share/");
  });

  it("uses the decrypted link for an owner in link mode", async () => {
    const { writeText } = harness();
    renderDialog();
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "General access" }),
      "Anyone with the link",
    );
    await userEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}/share/secret-token`,
      );
    });
  });

  it("posts the invite with an explicit role and adds it to the list", async () => {
    const { fetchMock } = harness();
    renderDialog();
    await userEvent.type(
      screen.getByRole("textbox", { name: "Email" }),
      "new@example.com",
    );
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([input, init]) =>
          String(input).endsWith("/invites") && init?.method === "POST",
      );
      expect(call).toBeTruthy();
      expect(JSON.parse(String(call![1]!.body))).toEqual({
        email: "new@example.com",
        role: "editor",
      });
    });
    expect(await screen.findByText("new@example.com")).toBeTruthy();
  });

  it("renders up to three presence avatars plus an overflow count", () => {
    renderDialog({
      participants: [
        { name: "Ada", colour: "#abc" },
        { name: "Grace", colour: "#def" },
        { name: "Alan", colour: "#123" },
        { name: "Bob", colour: "#456" },
        { name: "Carol", colour: "#789" },
      ],
    });
    expect(screen.getAllByTestId("presence-avatar")).toHaveLength(3);
    expect(screen.getByText("+2")).toBeTruthy();
  });
});

describe("ShareDialog invite link and access management", () => {
  it("offers a copyable invite link right after creating an invite", async () => {
    const { writeText } = harness();
    renderDialog();
    await waitFor(() => expect(screen.getAllByTestId("person-row").length).toBeGreaterThan(0));
    await userEvent.type(screen.getByRole("textbox", { name: "Email" }), "new@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    const copy = await screen.findByRole("button", { name: "Copy invite link for new@example.com" });
    await userEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith("http://localhost:3000/join/token");
  });

  it("lets the owner change a member role and remove a member", async () => {
    const { fetchMock } = harness();
    renderDialog();
    const manage = await screen.findByRole("button", { name: "Manage access for grace@example.com" });
    await userEvent.click(manage);
    await userEvent.click(await screen.findByRole("menuitem", { name: "can view" }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input).includes("/collaborators/u2") && init?.method === "PATCH",
        ),
      ).toBe(true),
    );
    await userEvent.click(screen.getByRole("button", { name: "Manage access for grace@example.com" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "remove" }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input).includes("/collaborators/u2") && init?.method === "DELETE",
        ),
      ).toBe(true),
    );
  });

  it("lets the owner change and revoke a pending invitation", async () => {
    const { fetchMock } = harness();
    renderDialog();
    const manage = await screen.findByRole("button", { name: "Manage invitation for pending@example.com" });
    await userEvent.click(manage);
    await userEvent.click(await screen.findByRole("menuitem", { name: "can edit" }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) => String(input).includes("/invites/i1") && init?.method === "PATCH",
        ),
      ).toBe(true),
    );
    await userEvent.click(screen.getByRole("button", { name: "Manage invitation for pending@example.com" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "remove" }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) => String(input).includes("/invites/i1") && init?.method === "DELETE",
        ),
      ).toBe(true),
    );
  });
});
