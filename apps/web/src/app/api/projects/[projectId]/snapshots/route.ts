import { headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { requireProjectAccess, resolvePrincipal } from "@/lib/access";
import { errorResponse } from "@/auth/route-errors";
import { listSnapshots } from "@spektrum/db/snapshots";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ projectId: string }> },
) {
  try {
    const { projectId } = await ctx.params;
    if (!UUID_RE.test(projectId)) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    const principal = await resolvePrincipal(await headers());
    const access = await requireProjectAccess(principal, projectId, "viewer");
    return NextResponse.json({
      snapshots: await listSnapshots(access.project.ownerId, projectId),
    });
  } catch (e) {
    return errorResponse(e);
  }
}
