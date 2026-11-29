// POST /api/projects/:projectId/renders — commit a browser compile result.
// Registered callers keep the session path; a link cookie is only consulted
// when requireUser throws (anonymous guest fallback).
import { headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/auth/session";
import { requireProjectAccess, resolvePrincipal, type Principal } from "@/lib/access";
import { errorResponse } from "@/auth/route-errors";
import { assertSameOrigin } from "@spektrum/shared/http/guard";
import { loadWebEnv } from "@spektrum/shared/env";
import { diagnosticSchema, projectStatsSchema } from "@spektrum/shared/compile";
import {
  commitRenderForPrincipal,
  CommitRenderError,
  type CommitRenderBody,
} from "@/lib/render-commit";
import { flushProject } from "@/lib/yjs-store";

export const runtime = "nodejs";
export const maxDuration = 300;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const commitRenderBodySchema = z.object({
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  mainFile: z.string().min(1).max(200),
  pdfKey: z.string().min(1).max(1024),
  synctexKey: z.string().min(1).max(1024).nullable(),
  log: z.string().max(4_000_000).nullable(),
  diagnostics: z.array(diagnosticSchema).max(500).nullable(),
  stats: projectStatsSchema.nullable(),
  durationMs: z.number().finite().nonnegative().nullable(),
});

const STATUS: Record<CommitRenderError["code"], number> = {
  not_found: 404,
  bad_request: 400,
  too_large: 413,
};

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ projectId: string }> },
) {
  try {
    let principal: Principal;
    try {
      const user = await requireUser();
      // The registered auth shape is derived from the session, never from a
      // cookie: global roles never bypass project membership.
      principal = { kind: "user", id: user.id, role: user.role };
    } catch (error) {
      const fromLink = await resolvePrincipal(await headers());
      if (!fromLink) throw error;
      principal = fromLink;
    }
    assertSameOrigin(req, loadWebEnv().authUrl);
    const { projectId } = await ctx.params;
    if (!UUID_RE.test(projectId)) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    // Compile/PDF viewing are viewer capabilities (decision 3). The commit only
    // persists an owner-scoped render row; it never mutates a document.
    const access = await requireProjectAccess(principal, projectId, "viewer");
    const body: CommitRenderBody = commitRenderBodySchema.parse(await req.json());
    // Belt-and-braces barrier: runLocalCompile already flushes before the
    // compile, but a commit must never persist a render against stale text if
    // a client skipped that step.
    await flushProject(projectId);
    return NextResponse.json(await commitRenderForPrincipal(access, projectId, body));
  } catch (error) {
    if (error instanceof CommitRenderError) {
      return NextResponse.json(
        { error: error.code },
        { status: STATUS[error.code] },
      );
    }
    return errorResponse(error);
  }
}
