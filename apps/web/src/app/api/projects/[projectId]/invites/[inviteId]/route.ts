// PATCH/DELETE /api/projects/:projectId/invites/:inviteId — owner only.
import { headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { assertSameOrigin } from "@spektrum/shared/http/guard";
import { loadWebEnv } from "@spektrum/shared/env";
import { ForbiddenError } from "@/auth/session";
import { errorResponse } from "@/auth/route-errors";
import { requireProjectSharingAccess, resolvePrincipal } from "@/lib/access";
import { revokeProjectInvite, updateProjectInviteRole } from "@/lib/share-tokens";

const roleSchema = z.object({ role: z.enum(["editor", "viewer"]) });
const idSchema = z.string().uuid();

type Context = { params: Promise<{ projectId: string; inviteId: string }> };

async function ownerAccess(ctx: Context) {
  const { projectId, inviteId } = await ctx.params;
  idSchema.parse(inviteId);
  const principal = await resolvePrincipal(await headers());
  const access = await requireProjectSharingAccess(principal, projectId);
  if (access.role !== "owner") throw new ForbiddenError("project_access");
  return access.project.id;
}

export async function PATCH(req: NextRequest, ctx: Context) {
  try {
    assertSameOrigin(req, loadWebEnv().authUrl);
    const projectId = await ownerAccess(ctx);
    const { inviteId } = await ctx.params;
    const { role } = roleSchema.parse(await req.json());
    const changed = await updateProjectInviteRole(projectId, inviteId, role);
    if (!changed) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ ok: true, role });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(req: NextRequest, ctx: Context) {
  try {
    assertSameOrigin(req, loadWebEnv().authUrl);
    const projectId = await ownerAccess(ctx);
    const { inviteId } = await ctx.params;
    const changed = await revokeProjectInvite(projectId, inviteId);
    if (!changed) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
