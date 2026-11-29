// POST /api/projects/:projectId/projections/flush — the projection barrier.
//
// The browser cannot import flushProject (it is server-only): it calls this
// route before asking for a compile so the server first folds every pending
// Yjs update into documents.content. A missing/denied project is never probed
// for detail: the access layer's errors keep their usual HTTP mapping.
import { headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { requireProjectAccess, resolvePrincipal } from "@/lib/access";
import { errorResponse } from "@/auth/route-errors";
import { flushProject } from "@/lib/yjs-store";

export const runtime = "nodejs";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  _req: NextRequest,
  ctx: { params: Promise<{ projectId: string }> },
) {
  try {
    const { projectId } = await ctx.params;
    if (!UUID_RE.test(projectId)) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    const principal = await resolvePrincipal(await headers());
    // A viewer may trigger a flush; it only reads rooms and writes the same
    // merged text the editor already published. Compile keeps viewer access.
    await requireProjectAccess(principal, projectId, "viewer");
    const revision = await flushProject(projectId);
    return NextResponse.json({ revision });
  } catch (error) {
    return errorResponse(error);
  }
}
