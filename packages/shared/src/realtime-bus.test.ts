// Realtime fan-out has two transports: Upstash REST + SSE on Vercel (no TCP
// sockets in a Function) and ioredis pub/sub on VPS/dev. Both are faked here so
// the round-trip is deterministic and offline.
import { describe, expect, it, vi } from "vitest";
import type { RedisLike } from "./rate-limit-rest";
import { createRealtimeBus } from "./realtime-bus";

const ENCODER = new TextEncoder();

describe("realtimeBus", () => {
  it("round-trips a payload over the Upstash REST SSE transport", async () => {
    const REST_URL = "https://rest.upstash.example";
    const streams = new Map<string, (frame: string) => void>();
    const calls: { url: string; headers: Record<string, string>; command?: string[] }[] = [];

    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      const headers = Object.fromEntries(new Headers(init.headers).entries());
      calls.push({ url, headers });
      if (url.startsWith(`${REST_URL}/subscribe/`)) {
        const channel = decodeURIComponent(url.slice(`${REST_URL}/subscribe/`.length));
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            streams.set(channel, (frame) => controller.enqueue(ENCODER.encode(frame)));
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      const command = JSON.parse(String(init.body)) as string[];
      calls[calls.length - 1]!.command = command;
      expect(command[0]).toBe("PUBLISH");
      streams.get(command[1]!)?.(
        `data: message,${command[1]},${command[2]}\n\n`,
      );
      return new Response(JSON.stringify({ result: 1 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const bus = createRealtimeBus({
      transport: "rest",
      restUrl: REST_URL,
      restToken: "rest-token",
      fetch: fetchImpl,
    });
    const received: unknown[] = [];
    const unsubscribe = bus.subscribe<{ hello: string }>("room", (payload) => {
      received.push(payload);
    });

    await vi.waitFor(() => expect(streams.has("room")).toBe(true));
    const subscribeCall = calls.find((call) => call.url.includes("/subscribe/"));
    expect(subscribeCall?.headers.accept).toBe("text/event-stream");
    expect(subscribeCall?.headers.authorization).toBe("Bearer rest-token");

    await bus.publish("room", { hello: "world" });
    await vi.waitFor(() => expect(received).toEqual([{ hello: "world" }]));

    unsubscribe();
    await bus.publish("room", { hello: "again" });
    expect(received).toEqual([{ hello: "world" }]);
  });

  it("round-trips a payload over the ioredis pub/sub transport", async () => {
    const listeners = new Set<(channel: string, message: string) => void>();
    const subscribed = new Set<string>();
    const tcpClient = {
      subscribe: vi.fn(async (channel: string) => {
        subscribed.add(channel);
        return 1;
      }),
      on: vi.fn((event: string, listener: (channel: string, message: string) => void) => {
        if (event === "message") listeners.add(listener);
        return tcpClient;
      }),
      unsubscribe: vi.fn(async (channel: string) => {
        subscribed.delete(channel);
        return 1;
      }),
      quit: vi.fn(async () => "OK"),
    };
    const redis = {
      publish: vi.fn(async (channel: string, message: string) => {
        for (const listener of listeners) listener(channel, message);
        return 1;
      }),
    } as unknown as RedisLike;

    const bus = createRealtimeBus({ transport: "tcp", redis, tcpClient });
    const received: unknown[] = [];
    const unsubscribe = bus.subscribe<{ update: number }>("room", (payload) => {
      received.push(payload);
    });

    await vi.waitFor(() => expect(subscribed.has("room")).toBe(true));
    await bus.publish("room", { update: 7 });
    expect(received).toEqual([{ update: 7 }]);

    unsubscribe();
    await vi.waitFor(() => expect(subscribed.has("room")).toBe(false));
    await bus.publish("room", { update: 8 });
    expect(received).toEqual([{ update: 7 }]);
  });

  it("does not cross channels", async () => {
    const listeners = new Set<(channel: string, message: string) => void>();
    const tcpClient = {
      subscribe: vi.fn(async (_channel: string) => 1),
      on: vi.fn((event: string, listener: (channel: string, message: string) => void) => {
        if (event === "message") listeners.add(listener);
        return tcpClient;
      }),
      unsubscribe: vi.fn(async (_channel: string) => 1),
      quit: vi.fn(async () => "OK"),
    };
    const redis = {
      publish: vi.fn(async (channel: string, message: string) => {
        for (const listener of listeners) listener(channel, message);
        return 1;
      }),
    } as unknown as RedisLike;
    const bus = createRealtimeBus({ transport: "tcp", redis, tcpClient });
    const a: unknown[] = [];
    const b: unknown[] = [];
    bus.subscribe("a", (p) => a.push(p));
    bus.subscribe("b", (p) => b.push(p));

    await bus.publish("a", "first");
    expect(a).toEqual(["first"]);
    expect(b).toEqual([]);
  });
});
