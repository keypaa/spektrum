import { headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { requireProjectAccess, resolvePrincipal } from "@/lib/access";
import { errorResponse } from "@/auth/route-errors";
import { getRenderLogForProject } from "@/lib/render-store";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REVISION_RE = /^[0-9a-f]{64}$/;

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ projectId: string; revision: string }> },
) {
  try {
    const { projectId, revision } = await ctx.params;
    if (!UUID_RE.test(projectId) || !REVISION_RE.test(revision)) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    const principal = await resolvePrincipal(await headers());
    await requireProjectAccess(principal, projectId, "viewer");
    const log = await getRenderLogForProject(projectId, revision);
    if (log === null) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    return NextResponse.json({ log });
  } catch (e) {
    return errorResponse(e);
  }
}
