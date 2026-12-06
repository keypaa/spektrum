// PATCH/DELETE /api/projects/:projectId/collaborators/:userId — owner only.
import { headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { assertSameOrigin } from "@spektrum/shared/http/guard";
import { loadWebEnv } from "@spektrum/shared/env";
import { ForbiddenError } from "@/auth/session";
import { errorResponse } from "@/auth/route-errors";
import { requireProjectSharingAccess, resolvePrincipal } from "@/lib/access";
import { removeCollaborator, updateCollaboratorRole } from "@/lib/share-tokens";

const roleSchema = z.object({ role: z.enum(["editor", "viewer"]) });

type Context = { params: Promise<{ projectId: string; userId: string }> };

async function ownerAccess(ctx: Context) {
  const { projectId } = await ctx.params;
  const principal = await resolvePrincipal(await headers());
  const access = await requireProjectSharingAccess(principal, projectId);
  if (access.role !== "owner") throw new ForbiddenError("project_access");
  return access;
}

export async function PATCH(req: NextRequest, ctx: Context) {
  try {
    assertSameOrigin(req, loadWebEnv().authUrl);
    const access = await ownerAccess(ctx);
    const { userId } = await ctx.params;
    if (userId === access.project.ownerId) {
      throw new ForbiddenError("owner_role");
    }
    const { role } = roleSchema.parse(await req.json());
    const changed = await updateCollaboratorRole(access.project.id, userId, role);
    if (!changed) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ ok: true, userId, role });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(req: NextRequest, ctx: Context) {
  try {
    assertSameOrigin(req, loadWebEnv().authUrl);
    const access = await ownerAccess(ctx);
    const { userId } = await ctx.params;
    if (userId === access.project.ownerId) {
      throw new ForbiddenError("owner_role");
    }
    const removed = await removeCollaborator(access.project.id, userId);
    if (!removed) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
