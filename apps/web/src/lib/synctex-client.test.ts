// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchSyncTex } from "./synctex-client";

afterEach(() => vi.unstubAllGlobals());

describe("fetchSyncTex", () => {
  it("reads the map from the project's synctex route", async () => {
    const revision = "a".repeat(64);
    const fetchMock = vi.fn(
      async (_input: string | URL | Request) =>
        new Response(JSON.stringify({ forward: {}, backward: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const map = await fetchSyncTex("p1", revision);

    expect(map).toEqual({ forward: {}, backward: [] });
    expect(fetchMock.mock.calls[0]![0]).toBe(
      `/api/projects/p1/render/${revision}/synctex`,
    );
  });

  it("returns null when the map fetch fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 404 })),
    );
    expect(await fetchSyncTex("p1", "a".repeat(64))).toBeNull();
  });

  it("returns null when the response is not a valid SyncTeX map", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ backward: "nope" }), { status: 200 }),
      ),
    );
    expect(await fetchSyncTex("p1", "a".repeat(64))).toBeNull();
  });
});
