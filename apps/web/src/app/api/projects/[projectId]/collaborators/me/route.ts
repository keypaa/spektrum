// DELETE /api/projects/:projectId/collaborators/me — a registered member
// leaves a shared project. Owners cannot leave (they would orphan the project)
// and link holders are not members (decision 23).
import { headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { assertSameOrigin } from "@spektrum/shared/http/guard";
import { loadWebEnv } from "@spektrum/shared/env";
import { ForbiddenError } from "@/auth/session";
import { errorResponse } from "@/auth/route-errors";
import { requireProjectSharingAccess, resolvePrincipal } from "@/lib/access";
import { removeCollaborator } from "@/lib/share-tokens";

type Context = { params: Promise<{ projectId: string }> };

export async function DELETE(req: NextRequest, ctx: Context) {
  try {
    assertSameOrigin(req, loadWebEnv().authUrl);
    const { projectId } = await ctx.params;
    const principal = await resolvePrincipal(await headers());
    const access = await requireProjectSharingAccess(principal, projectId);
    if (access.principal.kind !== "user" || access.principal.id === access.project.ownerId) {
      throw new ForbiddenError("project_access");
    }
    const removed = await removeCollaborator(access.project.id, access.principal.id);
    if (!removed) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
