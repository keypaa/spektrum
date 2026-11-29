// @vitest-environment node
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { LINK_ACCESS_COOKIE } from "@spektrum/shared/link-access";
import proxy, { config as proxyConfig } from "./proxy";

describe("proxy public paths", () => {
  it("serves the favicon and icon without a session", () => {
    for (const path of ["/favicon.ico", "/icon.svg"]) {
      const response = proxy(new NextRequest(`http://localhost${path}`));
      expect(response.headers.get("location"), path).toBeNull();
    }
  });

  it("serves the public signup page without a session", () => {
    const response = proxy(new NextRequest("http://localhost/signup"));
    expect(response.headers.get("location")).toBeNull();
  });

  it("still redirects unauthenticated app pages", () => {
    const response = proxy(new NextRequest("http://localhost/u/abc"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("/login");
  });
});

describe("proxy collaboration pre-filter", () => {
  it("passes public share, join, realtime and feedback paths without a session", () => {
    const paths = [
      "/share/a-share-token",
      "/join/an-invite-token",
      "/api/realtime/00000000-0000-4000-8000-000000000000",
      "/api/feedback",
    ];
    for (const path of paths) {
      const response = proxy(new NextRequest(`http://localhost${path}`));
      expect(response.status, path).toBe(200);
      expect(response.headers.get("location"), path).toBeNull();
    }
  });

  it("passes link-cookie-bearing editor and API paths without a session", () => {
    const headers = { cookie: `${LINK_ACCESS_COOKIE}=signed-value` };
    for (const path of [
      "/u/00000000-0000-4000-8000-000000000000",
      "/api/projects/00000000-0000-4000-8000-000000000000/tree",
      "/api/projects/00000000-0000-4000-8000-000000000000/documents",
    ]) {
      const response = proxy(new NextRequest(`http://localhost${path}`, { headers }));
      expect(response.status, path).toBe(200);
      expect(response.headers.get("location"), path).toBeNull();
    }
  });

  it("still 401s API project paths with neither cookie", () => {
    const response = proxy(
      new NextRequest("http://localhost/api/projects/00000000-0000-4000-8000-000000000000/tree"),
    );
    expect(response.status).toBe(401);
  });

  it("excludes the collaboration paths from its matcher", () => {
    const matcher = proxyConfig.matcher[0]!;
    const regex = new RegExp("^" + matcher.slice(2, -1));
    for (const path of ["/share/token", "/join/token", "/api/realtime/room", "/api/feedback"]) {
      expect(regex.test(path.slice(1)), path).toBe(false);
    }
    // Non-public app paths still run through the proxy (slash excluded).
    expect(regex.test("u/room")).toBe(true);
  });
});
