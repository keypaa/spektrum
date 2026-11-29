// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, pool } from "@spektrum/db";
import { feedback, users } from "@spektrum/db/schema";

const ids = vi.hoisted(() => ({
  user: "feedback-route-user",
}));

const ips = vi.hoisted(() => ({
  signed: "198.51.100.11",
  anonymous: "198.51.100.12",
  limited: "198.51.100.13",
  spoofed: "198.51.100.14",
  genuine: "198.51.100.15",
}));

const state = vi.hoisted(() => ({
  session: null as null | { user: { id: string } },
  counts: new Map<string, number>(),
  keys: [] as string[],
}));

vi.mock("@/auth/auth", () => ({
  auth: { api: { getSession: async () => state.session } },
}));

// A deterministic token bucket: the route's only responsibility is to choose
// the right key. Counting per key lets us prove a spoofed leftmost hop still
// hits the same bucket as the genuine rightmost hop.
vi.mock("@spektrum/shared/rate-limit", () => ({
  BUDGETS: { feedbackSubmit: { limit: 3, windowMs: 3_600_000 } },
  consume: async (key: string, budget: { limit: number }) => {
    state.keys.push(key);
    const count = (state.counts.get(key) ?? 0) + 1;
    state.counts.set(key, count);
    return { allowed: count <= budget.limit, retryAfterMs: 1000 };
  },
}));

import { POST } from "./route";

function req(body: unknown, forwarded: string = ips.signed) {
  return new Request("http://localhost:3000/api/feedback", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": forwarded },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }) as never;
}

beforeAll(async () => {
  await db.insert(users).values({
    id: ids.user,
    email: `${ids.user}@test.local`,
    name: "Feedback User",
  });
});

beforeEach(async () => {
  state.session = null;
  state.counts = new Map();
  state.keys = [];
  await db.delete(feedback).where(inArray(feedback.ip, Object.values(ips)));
});

afterEach(() => {
  vi.clearAllMocks();
});

afterAll(async () => {
  await db.delete(feedback).where(inArray(feedback.ip, Object.values(ips)));
  await db.delete(users).where(eq(users.id, ids.user));
  await pool.end();
});

describe("POST /api/feedback", () => {
  it("stores rating, comment, trusted IP and the signed-in user's id", async () => {
    state.session = { user: { id: ids.user } };
    const response = await POST(
      req({ rating: "helpful", comment: "Very useful" }, ips.signed),
    );
    expect(response.status).toBe(201);

    const rows = await db.select().from(feedback).where(inArray(feedback.ip, [ips.signed]));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: ids.user,
      rating: "helpful",
      comment: "Very useful",
      ip: ips.signed,
    });
  });

  it("needs no session and stores a null userId", async () => {
    const response = await POST(req({ rating: "needs_work" }, ips.anonymous));
    expect(response.status).toBe(201);

    const rows = await db.select().from(feedback).where(inArray(feedback.ip, [ips.anonymous]));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.userId).toBeNull();
    expect(rows[0]!.rating).toBe("needs_work");
    expect(rows[0]!.comment).toBeNull();
  });

  it("returns 429 with Retry-After once the hourly budget is spent", async () => {
    for (let i = 0; i < 3; i++) {
      expect((await POST(req({ rating: "helpful" }, ips.limited))).status).toBe(201);
    }
    const limited = await POST(req({ rating: "helpful" }, ips.limited));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();

    const rows = await db.select().from(feedback).where(inArray(feedback.ip, [ips.limited]));
    expect(rows).toHaveLength(3);
  });

  it("cannot be bypassed by spoofing the leftmost forwarded hop", async () => {
    for (const spoof of ["1.1.1.1", "2.2.2.2", "3.3.3.3"]) {
      const response = await POST(
        req({ rating: "needs_work", comment: "spoof" }, `${spoof}, ${ips.spoofed}`),
      );
      expect(response.status).toBe(201);
    }
    const blocked = await POST(
      req({ rating: "needs_work" }, `4.4.4.4, ${ips.spoofed}`),
    );
    expect(blocked.status).toBe(429);
    expect(state.keys).toEqual(Array(4).fill(`feedback:${ips.spoofed}`));

    const rows = await db.select().from(feedback).where(inArray(feedback.ip, [ips.spoofed]));
    expect(rows.map((row) => row.ip)).toEqual(Array(3).fill(ips.spoofed));

    // A genuinely different rightmost hop still has its own bucket.
    expect((await POST(req({ rating: "helpful" }, `9.9.9.9, ${ips.genuine}`))).status).toBe(201);
  });

  it("ignores a client-supplied x-real-ip when the platform did not add a hop", async () => {
    const response = await POST(
      new Request("http://localhost:3000/api/feedback", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": ips.spoofed,
        },
        body: JSON.stringify({ rating: "helpful" }),
      }) as never,
    );
    expect(response.status).toBe(201);
    expect(state.keys).toEqual(["feedback:unknown"]);
  });

  it("rejects an invalid rating or a malformed body", async () => {
    expect((await POST(req({ rating: "amazing" }))).status).toBe(400);
    expect((await POST(req({ comment: "no rating" }))).status).toBe(400);
    expect(state.keys).toEqual([]);
  });
});
