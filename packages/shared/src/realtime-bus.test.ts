// Realtime fan-out has two transports: Upstash REST + SSE on Vercel (no TCP
// sockets in a Function) and ioredis pub/sub on VPS/dev. Both are faked here so
// the round-trip is deterministic and offline. The bus is a verbatim string
// transport: JSON / base64 encoding belongs to the caller (Task 8).
import { describe, expect, it, vi } from "vitest";
import type { RedisLike } from "./rate-limit-rest";
import { createRealtimeBus } from "./realtime-bus";

const ENCODER = new TextEncoder();

function tcpFakes() {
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
  return { listeners, subscribed, tcpClient, redis };
}

function restFakes(restUrl: string) {
  const streams = new Map<string, (frame: string) => void>();
  const commands: string[][] = [];
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    if (url.startsWith(`${restUrl}/subscribe/`)) {
      const channel = decodeURIComponent(url.slice(`${restUrl}/subscribe/`.length));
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
    commands.push(command);
    streams.get(command[1]!)?.(`data: message,${command[1]},${command[2]}\n\n`);
    return new Response(JSON.stringify({ result: 1 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return { streams, commands, fetchImpl };
}

describe("realtimeBus", () => {
  it("round-trips a string verbatim over the Upstash REST SSE transport", async () => {
    const REST_URL = "https://rest.upstash.example";
    const { streams, commands, fetchImpl } = restFakes(REST_URL);
    const bus = createRealtimeBus({
      transport: "rest",
      restUrl: REST_URL,
      restToken: "rest-token",
      fetch: fetchImpl,
    });
    const received: string[] = [];
    const unsubscribe = bus.subscribe("room", (payload) => {
      received.push(payload);
    });

    await vi.waitFor(() => expect(streams.has("room")).toBe(true));
    const subscribeCall = fetchImpl.mock.calls.find(([url]) =>
      String(url).includes("/subscribe/"),
    );
    expect(new Headers(subscribeCall?.[1].headers).get("accept")).toBe("text/event-stream");
    expect(new Headers(subscribeCall?.[1].headers).get("authorization")).toBe(
      "Bearer rest-token",
    );

    // JSON-looking and comma-bearing strings must reach the handler unchanged:
    // the bus does not encode, decode or re-frame the payload.
    const payload = '{"hello":"world","items":[1,2]}';
    await bus.publish("room", payload);
    expect(commands[0]?.slice(0, 2)).toEqual(["PUBLISH", "room"]);
    expect(commands[0]?.[2]).toBe(payload);
    await vi.waitFor(() => expect(received).toEqual([payload]));

    unsubscribe();
    await bus.publish("room", "after-unsubscribe");
    expect(received).toEqual([payload]);
  });

  it("round-trips a string verbatim over the ioredis pub/sub transport", async () => {
    const { subscribed, tcpClient, redis } = tcpFakes();
    const bus = createRealtimeBus({ transport: "tcp", redis, tcpClient });
    const received: string[] = [];
    const unsubscribe = bus.subscribe("room", (payload) => {
      received.push(payload);
    });

    await vi.waitFor(() => expect(subscribed.has("room")).toBe(true));
    const payload = '{"update":7}';
    await bus.publish("room", payload);
    expect(redis.publish).toHaveBeenCalledWith("room", payload);
    expect(received).toEqual([payload]);

    unsubscribe();
    await vi.waitFor(() => expect(subscribed.has("room")).toBe(false));
    await bus.publish("room", '{"update":8}');
    expect(received).toEqual([payload]);
  });

  it("does not cross channels", async () => {
    const { redis, tcpClient } = tcpFakes();
    const bus = createRealtimeBus({ transport: "tcp", redis, tcpClient });
    const a: string[] = [];
    const b: string[] = [];
    bus.subscribe("a", (p) => a.push(p));
    bus.subscribe("b", (p) => b.push(p));

    await bus.publish("a", "first");
    expect(a).toEqual(["first"]);
    expect(b).toEqual([]);
  });

  it("isolates a throwing REST subscriber from the other handlers and the stream", async () => {
    const REST_URL = "https://rest.upstash.example";
    const { streams, fetchImpl } = restFakes(REST_URL);
    const bus = createRealtimeBus({
      transport: "rest",
      restUrl: REST_URL,
      restToken: "rest-token",
      fetch: fetchImpl,
    });
    const good: string[] = [];
    bus.subscribe("room", () => {
      throw new Error("bad consumer");
    });
    bus.subscribe("room", (payload) => good.push(payload));

    await vi.waitFor(() => expect(streams.has("room")).toBe(true));
    await bus.publish("room", "one");
    await bus.publish("room", "two");
    expect(good).toEqual(["one", "two"]);
  });

  it("isolates a throwing ioredis subscriber from the other handlers", async () => {
    const { subscribed, tcpClient, redis } = tcpFakes();
    const bus = createRealtimeBus({ transport: "tcp", redis, tcpClient });
    const good: string[] = [];
    bus.subscribe("room", () => {
      throw new Error("bad consumer");
    });
    bus.subscribe("room", (payload) => good.push(payload));

    await vi.waitFor(() => expect(subscribed.has("room")).toBe(true));
    await expect(bus.publish("room", "one")).resolves.toBeUndefined();
    await expect(bus.publish("room", "two")).resolves.toBeUndefined();
    expect(good).toEqual(["one", "two"]);
  });
});
