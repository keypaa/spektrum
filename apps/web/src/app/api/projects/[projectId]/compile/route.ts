import { headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireProjectAccess, resolvePrincipal } from "@/lib/access";
import { errorResponse } from "@/auth/route-errors";
import { assertSameOrigin } from "@spektrum/shared/http/guard";
import { loadWebEnv } from "@spektrum/shared/env";
import { DocumentPathError } from "@/lib/documents";
import { enqueueProjectCompileForPrincipal } from "@/lib/compile-request";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bodySchema = z.object({
  mainFile: z.string().min(1).max(200),
  force: z.boolean().optional().default(false),
});

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ projectId: string }> },
) {
  try {
    assertSameOrigin(req, loadWebEnv().authUrl);
    const { projectId } = await ctx.params;
    if (!UUID_RE.test(projectId)) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    const principal = await resolvePrincipal(await headers());
    // Compiling spends budget and starts worker jobs: a viewer (or read-only
    // guest) may read renders but never enqueue one.
    const access = await requireProjectAccess(principal, projectId, "editor");
    const body = bodySchema.parse(await req.json());
    // Guests and members compile through the verified ProjectAccess; a guest
    // without a stable id is budgeted by the client hop behind the proxy.
    const ipHop =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip")?.trim() ||
      undefined;
    const result = await enqueueProjectCompileForPrincipal(
      access,
      body.mainFile,
      { force: body.force, ipHop },
    );

    if (result.kind === "not_found") {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    if (result.kind === "rate_limited") {
      return NextResponse.json(
        { error: "rate_limited" },
        {
          status: 429,
          headers: {
            "Retry-After": String(
              Math.max(1, Math.ceil(result.retryAfterMs / 1000)),
            ),
          },
        },
      );
    }
    if (result.kind === "cached") {
      return NextResponse.json({ revision: result.revision, cached: true });
    }
    return NextResponse.json({ revision: result.revision }, { status: 202 });
  } catch (error) {
    if (error instanceof DocumentPathError) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    return errorResponse(error);
  }
}
