// GET /api/projects/:projectId/render/:revision/synctex/url
//   -> { url }: short-lived signed GET for the caller's SyncTeX object.
// Access is resolved on every request; no raw key from the browser is accepted.
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { requireProjectAccess, resolvePrincipal } from "@/lib/access";
import { errorResponse } from "@/auth/route-errors";
import { getRenderForProject } from "@/lib/render-store";
import { presignDownload } from "@spektrum/storage";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REVISION_RE = /^[0-9a-f]{64}$/;

export async function GET(
  _req: Request,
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
    const url = await presignDownload("pdf", found.synctexKey);
    return NextResponse.json({ url });
  } catch (e) {
    return errorResponse(e);
  }
}
