// Next 16 request gate — named proxy.ts, NOT middleware.ts (spec §3.5).
// Fast path only: checks the Better Auth session cookie is present.
// The real check (requireUser, including ban state) runs in the route/RSC,
// because only there can we read the DB session and revoke on ban.
import { NextRequest, NextResponse } from "next/server";
import { LINK_ACCESS_COOKIE } from "@spektrum/shared/link-access";

const PUBLIC_PATHS = [
  "/api/auth",
  "/api/health",
  // Guarded by METRICS_TOKEN inside the route (fails closed in production).
  "/api/metrics",
  "/login",
  "/signup",
  "/invite",
  // Sharing entry points. Each route/RSC calls resolvePrincipal itself; the
  // proxy only decides whether a request is allowed to reach that code.
  "/share",
  "/join",
  "/api/realtime",
  "/api/feedback",
  "/api/share/redeem",
  "/_next",
  "/fonts",
  "/favicon.ico",
  "/icon",
  "/icon.svg",
];

// Better Auth prefixes cookies with __Secure- when the base URL is https
// (production), so both names must be accepted.
const SESSION_COOKIE_NAMES = [
  "__Secure-better-auth.session_token",
  "better-auth.session_token",
];

export default function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (PUBLIC_PATHS.some((p) => pathname.startsWith(p))) {
    return NextResponse.next();
  }
  const sessionCookie = SESSION_COOKIE_NAMES.map(
    (name) => request.cookies.get(name)?.value,
  ).find(Boolean);
  // A link cookie lets a guest reach the editor and project APIs. This is a
  // pre-filter only: the signature, expiry, live token hash and role are all
  // checked again by resolvePrincipal / requireProjectAccess in the handler.
  const linkCookie = request.cookies.get(LINK_ACCESS_COOKIE)?.value;
  if (
    !sessionCookie &&
    linkCookie &&
    (pathname.startsWith("/u/") || pathname.startsWith("/api/projects/"))
  ) {
    return NextResponse.next();
  }
  if (!sessionCookie) {
    // API consumers get a real 401, browsers get the login redirect
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("from", pathname);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!api/auth|api/health|api/metrics|api/realtime|api/feedback|api/share/redeem|login|signup|invite|share|join|_next|fonts|favicon.ico|icon|icon.svg).*)",
  ],
};
