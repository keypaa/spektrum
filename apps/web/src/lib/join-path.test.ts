import { describe, expect, it } from "vitest";
import { joinTokenFromPath } from "./join-path";

describe("joinTokenFromPath", () => {
  it("extracts the token from a relative join path", () => {
    expect(joinTokenFromPath("/join/abc")).toBe("abc");
    expect(joinTokenFromPath("/join/abc?p=main.tex")).toBe("abc");
    expect(joinTokenFromPath("/join/a%2Fb")).toBe("a/b");
  });

  it("ignores missing, non-join and absolute URLs", () => {
    expect(joinTokenFromPath(null)).toBeNull();
    expect(joinTokenFromPath(undefined)).toBeNull();
    expect(joinTokenFromPath("/u/123")).toBeNull();
    expect(joinTokenFromPath("/join/")).toBeNull();
    expect(joinTokenFromPath("https://evil.test/join/abc")).toBeNull();
    expect(joinTokenFromPath("//evil.test/join/abc")).toBeNull();
  });
});
