import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  experimental_upgradeWebSocket,
  upgradeWebSocket,
} from "@vercel/functions";
import { createEncoder } from "lib0/encoding";
import { Awareness } from "y-protocols/awareness";
import {
  readSyncMessage,
  writeSyncStep1,
  writeSyncStep2,
  writeUpdate,
} from "y-protocols/sync";

// Export notes for Task 8 (installed @vercel/functions@3.12.0):
// upgradeWebSocket is the primary name; experimental_upgradeWebSocket is still
// exported and points to the same function. Use the primary name.
// The brief names encodeSyncMessage from y-protocols/sync, but that export does
// not exist in y-protocols@1.0.7. The current API is writeSyncStep1,
// writeSyncStep2, writeUpdate and readSyncMessage.

function subscribeRequest(
  restUrl: string,
  token: string,
  channel: string,
  signal?: AbortSignal,
): Request {
  return new Request(
    restUrl.replace(/\/$/, "") + "/subscribe/" + encodeURIComponent(channel),
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        Accept: "text/event-stream",
      },
      signal: signal ?? null,
    },
  );
}

function publishRequest(
  restUrl: string,
  token: string,
  channel: string,
  message: string,
): Request {
  return new Request(
    restUrl.replace(/\/$/, "") +
      "/publish/" +
      encodeURIComponent(channel) +
      "/" +
      encodeURIComponent(message),
    {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
    },
  );
}

async function nextSseData(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: TextDecoder,
  buffer: { text: string },
): Promise<string> {
  for (;;) {
    const newline = buffer.text.indexOf("\n");
    if (newline !== -1) {
      const line = buffer.text.slice(0, newline).trim();
      buffer.text = buffer.text.slice(newline + 1);
      if (line.startsWith("data:")) return line.slice(5).trim();
      continue;
    }
    const { value, done } = await reader.read();
    if (done) throw new Error("SSE stream closed before the expected data arrived");
    buffer.text += decoder.decode(value, { stream: true });
  }
}

describe("realtime API probe", () => {
  it("exposes the expected API on the installed packages", () => {
    expect(typeof upgradeWebSocket).toBe("function");
    expect(experimental_upgradeWebSocket).toBe(upgradeWebSocket);
    expect(typeof createEncoder).toBe("function");
    expect(typeof writeSyncStep1).toBe("function");
    expect(typeof writeSyncStep2).toBe("function");
    expect(typeof writeUpdate).toBe("function");
    expect(typeof readSyncMessage).toBe("function");
    expect(typeof Awareness).toBe("function");
  });

  it("records that y-websocket server helpers are not importable in a route handler", async () => {
    // y-websocket@3.1.0 exposes only the "." subpath in its exports map; the
    // old bin/utils server helpers raise ERR_PACKAGE_PATH_NOT_EXPORTED. Task 8
    // hand-rolls sync/awareness against y-protocols instead.
    const specifier = "y-websocket/bin/utils.js";
    let importable = true;
    try {
      await import(specifier);
    } catch {
      importable = false;
    }
    expect(importable).toBe(false);
  });

  describe("Upstash REST SSE spike", () => {
    // DOCUMENTED (not observed) Upstash free-tier limits, from the official
    // docs (checked 2026-11-28): 250 MB data, 500K commands/month, 10 GB
    // bandwidth, 10,000 commands/sec and 10,000 concurrent connections.
    // These are documentation, not measurements. No credentials were available
    // here; Task 8 MUST run the gated live spike below with real
    // UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN to record the observed
    // connection/command limits. REST SUBSCRIBE is a long-lived SSE stream and
    // each PUBLISH is one command, so the documented ceilings only justify a
    // budget, not a claimed measurement.
    it("receives a PUBLISHED message over an Upstash-shaped SSE stream", async () => {
      const subscribers = new Map<string, Set<(line: string) => void>>();
      let observedAccept: string | null = null;
      const server = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        if (url.pathname.startsWith("/subscribe/")) {
          const channel = decodeURIComponent(
            url.pathname.slice("/subscribe/".length),
          );
          observedAccept = req.headers.accept ?? null;
          res.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
          });
          const send = (data: string) => res.write("data: " + data + "\n\n");
          const listeners = subscribers.get(channel) ?? new Set();
          listeners.add(send);
          subscribers.set(channel, listeners);
          send("subscribe," + channel + ",1");
          req.on("close", () => listeners.delete(send));
          return;
        }
        if (url.pathname.startsWith("/publish/")) {
          const parts = url.pathname.split("/");
          const channel = decodeURIComponent(parts[2] ?? "");
          const message = decodeURIComponent(parts[3] ?? "");
          for (const send of subscribers.get(channel) ?? []) {
            send("message," + channel + "," + message);
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end("{\"result\":1}");
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = (server.address() as AddressInfo).port;
      const restUrl = "http://127.0.0.1:" + port;
      const channel = "probe-" + crypto.randomUUID();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        // Vercel-style handler: web-standard Request/fetch, no TCP sockets.
        const response = await fetch(
          subscribeRequest(restUrl, "test-token", channel, controller.signal),
        );
        expect(response.ok).toBe(true);
        expect(response.headers.get("content-type")).toContain("text/event-stream");
        reader = response.body?.getReader();
        expect(reader).toBeDefined();
        const decoder = new TextDecoder();
        const buffer = { text: "" };
        const ack = await nextSseData(reader!, decoder, buffer);
        expect(ack).toBe("subscribe," + channel + ",1");
        const published = await fetch(
          publishRequest(restUrl, "test-token", channel, "spike-message"),
        );
        expect(published.ok).toBe(true);
        const received = await nextSseData(reader!, decoder, buffer);
        expect(received).toBe("message," + channel + ",spike-message");
        expect(observedAccept).toBe("text/event-stream");
      } finally {
        clearTimeout(timer);
        controller.abort();
        await reader?.cancel().catch(() => undefined);
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    // Live spike (skipped here: no credentials). Task 8 must set
    // UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN and run this focused
    // test against a real free-tier database to record the OBSERVED
    // connection/command limits; the documented numbers above are not a
    // substitute for that measurement.
    it.skipIf(
      !process.env.UPSTASH_REDIS_REST_URL ||
        !process.env.UPSTASH_REDIS_REST_TOKEN,
    )(
      "live: POST /subscribe/<channel> receives a REST PUBLISH over SSE",
      async () => {
        const restUrl = process.env.UPSTASH_REDIS_REST_URL!;
        const token = process.env.UPSTASH_REDIS_REST_TOKEN!;
        const channel = "spektrum-probe-" + crypto.randomUUID();
        const message = "probe-" + crypto.randomUUID();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15_000);
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        try {
          const response = await fetch(
            subscribeRequest(restUrl, token, channel, controller.signal),
          );
          expect(response.ok).toBe(true);
          expect(response.headers.get("content-type")).toContain(
            "text/event-stream",
          );
          reader = response.body?.getReader();
          expect(reader).toBeDefined();
          const decoder = new TextDecoder();
          const buffer = { text: "" };
          expect(await nextSseData(reader!, decoder, buffer)).toContain(
            "subscribe," + channel,
          );
          const published = await fetch(
            publishRequest(restUrl, token, channel, message),
          );
          expect(published.ok).toBe(true);
          expect(await nextSseData(reader!, decoder, buffer)).toContain(
            "message," + channel + "," + message,
          );
        } finally {
          clearTimeout(timer);
          controller.abort();
          await reader?.cancel().catch(() => undefined);
        }
      },
      20_000,
    );
  });
});
