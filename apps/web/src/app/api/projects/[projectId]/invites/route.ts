// POST /api/projects/:projectId/invites — owner-only email invitations.
import { headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { BUDGETS, consume } from "@spektrum/shared/rate-limit";
import { assertSameOrigin } from "@spektrum/shared/http/guard";
import { loadWebEnv } from "@spektrum/shared/env";
import { ForbiddenError } from "@/auth/session";
import { errorResponse } from "@/auth/route-errors";
import { requireProjectSharingAccess, resolvePrincipal } from "@/lib/access";
import { createProjectInvite } from "@/lib/share-tokens";

const schema = z.object({
  email: z.string().trim().email().max(320),
  role: z.enum(["editor", "viewer"]).default("editor"),
});

type Context = { params: Promise<{ projectId: string }> };

export async function POST(req: NextRequest, ctx: Context) {
  try {
    assertSameOrigin(req, loadWebEnv().authUrl);
    const { projectId } = await ctx.params;
    const principal = await resolvePrincipal(await headers());
    const access = await requireProjectSharingAccess(principal, projectId);
    if (access.role !== "owner") throw new ForbiddenError("project_access");

    // requireProjectSharingAccess only returns registered principals.
    const actorId = access.principal.kind === "user" ? access.principal.id : "guest";
    const limited = await consume(`share-invite:${actorId}`, BUDGETS.shareInvite);
    if (!limited.allowed) {
      return NextResponse.json(
        { error: "too_many_requests", message: "Too many invitations. Try again later." },
        {
          status: 429,
          headers: {
            "retry-after": String(Math.max(1, Math.ceil(limited.retryAfterMs / 1000))),
          },
        },
      );
    }

    const body = schema.parse(await req.json());
    const { invite, url } = await createProjectInvite({
      projectId: access.project.id,
      email: body.email,
      role: body.role,
      createdBy: actorId,
    });
    return NextResponse.json({ invite, url }, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
