// @vitest-environment jsdom
//
// Deterministic reproduction of the production reconnect failure. Unlike the
// sibling hook tests, this file mounts the REAL `y-websocket` provider against
// FakeRealtimeServer, which mirrors the production `/api/realtime` framing
// byte-for-byte. The sync handshake on the wire is exercised, not a mock.

import { StrictMode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeRealtimeServer, MESSAGE_SYNC } from "./fake-realtime-server";
import { useCollabDocument, type CollabDocumentHandle } from "./use-collab-document";

// jsdom cannot resolve y-monaco's deep Monaco import; no Monaco target is
// published in this test, so the binding is never constructed.
vi.mock("y-monaco", () => ({ MonacoBinding: class {} }));

let server: FakeRealtimeServer;
let handle: CollabDocumentHandle;

function Harness() {
  handle = useCollabDocument({
    projectId: "p1",
    documentId: "d1",
    enabled: true,
    readOnly: false,
    user: { name: "Me" },
  });
  return (
    <div>
      <span data-testid="status">{handle.status}</span>
      <span data-testid="text">{handle.getText()}</span>
    </div>
  );
}

/** Let the fake socket's queued `open` callback and the resulting frames run. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  server = new FakeRealtimeServer("hello from room");
  vi.stubGlobal("WebSocket", server.websocketPolyfill());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  server.destroy();
});

describe("useCollabDocument real-provider reconnect", () => {
  it("syncs the room document and reaches connected with the real provider", async () => {
    render(<Harness />);
    await settle();

    expect(server.openedUrls[0]).toBe(
      "ws://localhost:3000/api/realtime/p1?room=p1%3Ad1",
    );
    expect(screen.getByTestId("status").textContent).toBe("connected");
    expect(screen.getByTestId("text").textContent).toBe("hello from room");
    // The real provider does send sync step 1; the server must parse it.
    expect(server.receivedMessageTypes).toContain(MESSAGE_SYNC);
    expect(server.processedSyncStep1).toBe(1);
    expect(handle.getText()).toBe("hello from room");
  });

  it("syncs after a StrictMode effect double-invoke without detaching the provider", async () => {
    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
    );
    await settle();

    expect(server.processedSyncStep1).toBe(1);
    expect(screen.getByTestId("status").textContent).toBe("connected");
    expect(handle.getText()).toBe("hello from room");
  });
});
