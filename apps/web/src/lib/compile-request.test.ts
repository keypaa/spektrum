import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  project: vi.fn(),
  document: vi.fn(),
  documents: vi.fn(),
  consume: vi.fn(),
  redisSet: vi.fn(),
  enqueueCompile: vi.fn(),
  select: vi.fn(),
}));

vi.mock("@spektrum/db", () => ({ db: { select: mocks.select } }));
vi.mock("@spektrum/shared/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@spektrum/shared/rate-limit")
  >();
  return {
    ...actual,
    consume: mocks.consume,
    getRedis: () => ({ set: mocks.redisSet }),
  };
});
vi.mock("./compile-queue", () => ({ enqueueCompile: mocks.enqueueCompile }));
vi.mock("./documents", () => ({
  getDocumentByPath: mocks.document,
  getDocumentByPathForProject: mocks.document,
  listRevisionDocuments: mocks.documents,
}));
vi.mock("./projects", () => ({ getProject: mocks.project }));

import {
  enqueueProjectCompile,
  enqueueProjectCompileForPrincipal,
} from "./compile-request";
import type { ProjectAccess } from "./access";

const emptyChain = {
  from: () => emptyChain,
  where: () => Promise.resolve([]),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.project.mockResolvedValue({ id: "project" });
  mocks.document.mockResolvedValue({ path: "main.tex" });
  mocks.documents.mockResolvedValue([]);
  mocks.consume.mockResolvedValue({ allowed: true });
  mocks.redisSet.mockResolvedValue("OK");
  mocks.enqueueCompile.mockResolvedValue(undefined);
  mocks.select.mockReturnValue(emptyChain);
});

describe("enqueueProjectCompile", () => {
  it("enqueues the BullMQ compile job under the user's budget", async () => {
    const result = await enqueueProjectCompile(
      { id: "user" },
      "11111111-1111-4111-8111-111111111111",
      "main.tex",
    );

    expect(result.kind).toBe("enqueued");
    if (result.kind !== "enqueued") throw new Error("expected enqueued");
    expect(mocks.enqueueCompile).toHaveBeenCalledWith({
      projectId: "11111111-1111-4111-8111-111111111111",
      revisionHash: result.revision,
      mainFile: "main.tex",
    });
    expect(mocks.redisSet).toHaveBeenCalledWith(
      expect.stringContaining("11111111-1111-4111-8111-111111111111"),
      result.revision,
    );
  });

  it("keeps the cached-revision short circuit", async () => {
    mocks.select.mockReturnValue({
      from: () => ({
        where: () => Promise.resolve([{ id: "render" }]),
      }),
    });

    const result = await enqueueProjectCompile(
      { id: "user" },
      "11111111-1111-4111-8111-111111111111",
      "main.tex",
    );

    expect(result.kind).toBe("cached");
    expect(mocks.consume).not.toHaveBeenCalled();
    expect(mocks.enqueueCompile).not.toHaveBeenCalled();
  });

  it("keeps the hourly and per-minute rate limits", async () => {
    mocks.consume.mockResolvedValueOnce({ allowed: false, retryAfterMs: 1234 });

    const result = await enqueueProjectCompile(
      { id: "user" },
      "11111111-1111-4111-8111-111111111111",
      "main.tex",
    );

    expect(result).toEqual({ kind: "rate_limited", retryAfterMs: 1234 });
    expect(mocks.redisSet).not.toHaveBeenCalled();
    expect(mocks.enqueueCompile).not.toHaveBeenCalled();
  });
});

describe("enqueueProjectCompileForPrincipal", () => {
  const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
  const guestAccess = (id = "guest-abc"): ProjectAccess => ({
    principal: {
      kind: "guest",
      id,
      projectId: PROJECT_ID,
      displayName: "Guest ABCD",
      colour: "#e0567b",
    },
    project: { id: PROJECT_ID, ownerId: "owner-1" },
    role: "editor",
  });

  it("lets a guest compile via the verified project access without an owner lookup", async () => {
    const result = await enqueueProjectCompileForPrincipal(
      guestAccess(),
      "main.tex",
    );

    expect(result.kind).toBe("enqueued");
    expect(mocks.project).not.toHaveBeenCalled();
    expect(mocks.document).toHaveBeenCalledWith(PROJECT_ID, "main.tex");
  });

  it("charges the compile budget to the guest, never the project owner", async () => {
    await enqueueProjectCompileForPrincipal(guestAccess(), "main.tex");

    const keys = mocks.consume.mock.calls.map((call) => call[0]);
    expect(keys).toEqual([
      "compileHourly:guest-abc",
      "compile:guest-abc",
    ]);
    expect(keys.some((key) => String(key).includes("owner-1"))).toBe(false);
  });

  it("falls back to the forwarded IP hop when a guest has no id", async () => {
    await enqueueProjectCompileForPrincipal(guestAccess(""), "main.tex", {
      ipHop: "203.0.113.7",
    });

    expect(mocks.consume.mock.calls.map((call) => call[0])).toEqual([
      "compileHourly:ip-203.0.113.7",
      "compile:ip-203.0.113.7",
    ]);
  });
});
