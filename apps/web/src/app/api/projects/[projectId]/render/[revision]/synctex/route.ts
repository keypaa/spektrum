import { headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { requireProjectAccess, resolvePrincipal } from "@/lib/access";
import { errorResponse } from "@/auth/route-errors";
import { getRenderForProject } from "@/lib/render-store";
import { getObject } from "@spektrum/storage";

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
    const found = await getRenderForProject(projectId, revision);
    if (!found?.synctexKey) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    const object = await getObject("pdf", found.synctexKey);
    return new Response(new Uint8Array(object.body), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
