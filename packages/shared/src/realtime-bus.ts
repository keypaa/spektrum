// Realtime fan-out — design §1 / §4 of 2026-11-28-collaboration-sharing.
// Two transports, one interface:
//   * VPS/dev: ioredis PUB/SUB over REDIS_URL (a long-lived TCP connection).
//   * Vercel: Upstash REST PUBLISH + SSE SUBSCRIBE. Functions cannot hold a
//     socket, so each subscriber streams <rest-url>/subscribe/<channel> with
//     Accept: text/event-stream and aborts the stream when it unsubscribes.
// Payloads are strings and passed verbatim: JSON / Yjs-base64 encoding is
// owned by the caller, never by this bus.
import Redis from "ioredis";
import { getRedis, type RedisLike } from "./rate-limit";
import { createRestRedis, type RedisRestFetch } from "./rate-limit-rest";

type Handler = (payload: string) => void;

/** The minimal ioredis pub/sub surface we need (also the test fake's shape). */
export interface TcpSubscriber {
  subscribe(channel: string): Promise<unknown> | unknown;
  on(event: "message", listener: (channel: string, message: string) => void): unknown;
  unsubscribe(channel: string): Promise<unknown> | unknown;
  quit(): Promise<unknown> | unknown;
}

export interface RealtimeBus {
  /** The payload is sent on the wire exactly as given — no codec in the bus. */
  publish(channel: string, payload: string): Promise<void>;
  /** Subscribe returns an idempotent unsubscribe function. */
  subscribe(channel: string, handler: (payload: string) => void): () => void;
}

export interface RealtimeBusOptions {
  /** Pin the transport; otherwise REDIS_URL selects TCP and REST is the default. */
  transport?: "tcp" | "rest";
  /** Override the publisher (tests inject a fake RedisLike). */
  redis?: RedisLike;
  /** Override ioredis construction (tests inject a fake subscriber). */
  tcpClient?: TcpSubscriber;
  restUrl?: string;
  restToken?: string;
  /** Override HTTP for both REST PUBLISH and the SSE subscription. */
  fetch?: RedisRestFetch;
}

function sseMessage(frame: string, channel: string): string | null {
  for (const line of frame.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trimStart();
    const first = data.indexOf(",");
    if (first === -1 || data.slice(0, first) !== "message") continue;
    const rest = data.slice(first + 1);
    const second = rest.indexOf(",");
    if (second === -1 || rest.slice(0, second) !== channel) continue;
    return rest.slice(second + 1);
  }
  return null;
}

export function createRealtimeBus(options: RealtimeBusOptions = {}): RealtimeBus {
  const handlers = new Map<string, Set<Handler>>();
  const restStreams = new Map<string, AbortController>();
  let tcpClient: TcpSubscriber | undefined;
  let publisher: RedisLike | undefined;

  const mode = (): "tcp" | "rest" =>
    options.transport ?? (process.env.REDIS_URL ? "tcp" : "rest");

  const pub = (): RedisLike => {
    if (options.redis) return options.redis;
    if (mode() === "rest" && options.fetch) {
      return (publisher ??= createRestRedis({
        url: options.restUrl ?? process.env.UPSTASH_REDIS_REST_URL ?? "",
        token: options.restToken ?? process.env.UPSTASH_REDIS_REST_TOKEN ?? "",
        fetch: options.fetch,
      }));
    }
    // getRedis already chooses ioredis vs REST and caches the adapter.
    return getRedis();
  };

  function dispatch(channel: string, message: string): void {
    const set = handlers.get(channel);
    if (!set) return;
    // One bad consumer must not tear down a shared SSE stream or throw inside
    // an ioredis EventEmitter: isolate every handler invocation.
    for (const handler of [...set]) {
      try {
        handler(message);
      } catch {
        // Deliberately swallowed — the bus is best effort and other
        // subscribers (and the transport) must keep working.
      }
    }
  }

  async function ensureTcp(): Promise<TcpSubscriber> {
    if (!tcpClient) {
      tcpClient =
        options.tcpClient ??
        (new Redis(process.env.REDIS_URL ?? "", {
          maxRetriesPerRequest: 2,
        }) as unknown as TcpSubscriber);
      tcpClient.on("message", (channel, message) => {
        try {
          dispatch(channel, message);
        } catch {
          // Defensive: dispatch already isolates handlers; never let a
          // listener error escape into ioredis's EventEmitter.
        }
      });
    }
    return tcpClient;
  }

  async function streamRest(channel: string, signal: AbortSignal): Promise<void> {
    const url = `${options.restUrl ?? process.env.UPSTASH_REDIS_REST_URL ?? ""}/subscribe/${encodeURIComponent(channel)}`;
    const token = options.restToken ?? process.env.UPSTASH_REDIS_REST_TOKEN ?? "";
    const http = options.fetch ?? globalThis.fetch;
    const response = await http(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "text/event-stream",
      },
      signal,
    });
    if (!response.ok || !response.body) {
      throw new Error(`Upstash SSE subscribe failed (${response.status})`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let end = buffer.indexOf("\n\n");
      while (end !== -1) {
        const message = sseMessage(buffer.slice(0, end), channel);
        if (message !== null) dispatch(channel, message);
        buffer = buffer.slice(end + 2);
        end = buffer.indexOf("\n\n");
      }
    }
  }

  return {
    async publish(channel, payload) {
      await pub().publish(channel, payload);
    },

    subscribe(channel: string, handler: (payload: string) => void): () => void {
      const set = handlers.get(channel) ?? new Set<Handler>();
      const wrapped = handler;
      const first = set.size === 0;
      set.add(wrapped);
      handlers.set(channel, set);

      if (first) {
        if (mode() === "tcp") {
          // The bus is best effort — a dropped subscriber must not reject the
          // caller's request; the socket will resync from persisted state.
          void ensureTcp()
            .then((client) => client.subscribe(channel))
            .catch(() => undefined);
        } else {
          const controller = new AbortController();
          restStreams.set(channel, controller);
          void streamRest(channel, controller.signal).catch(() => undefined);
        }
      }

      let active = true;
      return () => {
        if (!active) return;
        active = false;
        set.delete(wrapped);
        if (set.size !== 0) return;
        handlers.delete(channel);
        if (mode() === "tcp") {
          void ensureTcp()
            .then((client) => client.unsubscribe(channel))
            .catch(() => undefined);
        } else {
          restStreams.get(channel)?.abort();
          restStreams.delete(channel);
        }
      };
    },
  };
}

/** Process-wide singleton used by routes and route handlers. */
export const realtimeBus: RealtimeBus = createRealtimeBus();
