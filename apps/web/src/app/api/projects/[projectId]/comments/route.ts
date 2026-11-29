import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { assertSameOrigin } from "@spektrum/shared/http/guard";
import { loadWebEnv } from "@spektrum/shared/env";
import { ForbiddenError } from "@/auth/session";
import { errorResponse } from "@/auth/route-errors";
import { requireProjectAccess, resolvePrincipal } from "@/lib/access";
import { createComment, listComments } from "@/lib/comments";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createSchema = z
  .object({
    path: z.string().min(1).max(200),
    startLine: z.number().int().min(1),
    endLine: z.number().int().min(1),
    quote: z.string().trim().min(1),
    body: z.string().trim().min(1),
  })
  .refine((value) => value.endLine >= value.startLine, {
    path: ["endLine"],
    message: "endLine must not precede startLine",
  });

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ projectId: string }> },
): Promise<NextResponse> {
  try {
    const { projectId } = await ctx.params;
    if (!UUID_RE.test(projectId)) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    const principal = await resolvePrincipal(await headers());
    await requireProjectAccess(principal, projectId, "editor");
    return NextResponse.json({ comments: await listComments({ projectId }) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(
  req: Request,
  ctx: { params: Promise<{ projectId: string }> },
): Promise<NextResponse> {
  try {
    assertSameOrigin(req, loadWebEnv().authUrl);
    const { projectId } = await ctx.params;
    if (!UUID_RE.test(projectId)) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    const principal = await resolvePrincipal(await headers());
    const access = await requireProjectAccess(principal, projectId, "editor");
    // A link guest has no users row to attribute a comment to, and anonymous
    // commenting is out of scope (design §Non-goals).
    if (access.principal.kind !== "user") {
      throw new ForbiddenError("sharing");
    }
    const body = createSchema.parse(await req.json());
    const comment = await createComment({
      projectId,
      userId: access.principal.id,
      ...body,
    });
    return NextResponse.json({ comment }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
