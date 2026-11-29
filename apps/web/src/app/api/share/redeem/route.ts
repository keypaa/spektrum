// GET /api/share/redeem?token=<token>&p=<path> — redeem a link-mode share
// token. The cookie is set here (a Route Handler) because Next 16 forbids
// `cookies().set()` during Server Component rendering. The `/share/[token]`
// page validates the token and renders the UI; this handler performs the
// mutation and redirects to the editor.
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@spektrum/db";
import { documents } from "@spektrum/db/schema";
import { BUDGETS, consume } from "@spektrum/shared/rate-limit";
import { auth } from "@/auth/auth";
import {
  LINK_ACCESS_COOKIE,
  LINK_ACCESS_MAX_AGE_SECONDS,
  linkAccessCookieOptions,
  signLinkAccess,
  type LinkClaims,
} from "@/lib/access";
import { safeProjectPath, verifyShareToken } from "@/lib/share-tokens";

export const dynamic = "force-dynamic";

async function defaultPath(projectId: string): Promise<string | null> {
  const docs = await db
    .select({ id: documents.id, path: documents.path, kind: documents.kind })
    .from(documents)
    .where(eq(documents.projectId, projectId));
  return docs.find((d) => d.kind === "tex")?.path ?? docs[0]?.path ?? null;
}

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token") ?? "";
  const project = await verifyShareToken(token);
  if (!project) {
    return NextResponse.json({ error: "invalid_link" }, { status: 400 });
  }

  const ip = req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ?? "unknown";
  const limited = await consume(`link-redeem:${ip}`, BUDGETS.linkRedeem);
  if (!limited.allowed) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "retry-after": String(Math.max(1, Math.ceil(limited.retryAfterMs / 1000))) } },
    );
  }

  const session = await auth.api.getSession({ headers: req.headers });
  const userId = session?.user?.id;
  const claims: LinkClaims = {
    projectId: project.id,
    tokenHash: project.shareTokenHash!,
    exp: Math.floor(Date.now() / 1000) + LINK_ACCESS_MAX_AGE_SECONDS,
    ...(userId ? { userId } : {}),
  };
  const p = req.nextUrl.searchParams.get("p");
  const path = safeProjectPath(p) ?? (await defaultPath(project.id)) ?? "main.tex";
  const res = NextResponse.redirect(new URL(`/u/${project.id}?p=${encodeURIComponent(path)}`, req.url));
  res.cookies.set(LINK_ACCESS_COOKIE, signLinkAccess(claims), linkAccessCookieOptions());
  return res;
}
