import { headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { ForbiddenError } from "@/auth/session";
import { requireProjectAccess, resolvePrincipal } from "@/lib/access";
import { assertSameOrigin } from "@spektrum/shared/http/guard";
import { loadWebEnv } from "@spektrum/shared/env";
import { errorResponse } from "@/auth/route-errors";
import { listSnapshots, restoreSnapshots } from "@spektrum/db/snapshots";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  req: NextRequest,
  ctx: {
    params: Promise<{ projectId: string; snapshotId: string }>;
  },
) {
  try {
    assertSameOrigin(req, loadWebEnv().authUrl);
    const { projectId, snapshotId } = await ctx.params;
    if (!UUID_RE.test(projectId) || !UUID_RE.test(snapshotId)) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    // Viewers may list versions, but restoring rewrites documents: only the
    // owner. Authorize through the access layer so a stranger gets 404 while
    // a member with a role that is too low gets an honest 403.
    const principal = await resolvePrincipal(await headers());
    const access = await requireProjectAccess(principal, projectId, "viewer");
    if (access.role !== "owner") throw new ForbiddenError("project_access");
    const rows = await listSnapshots(access.project.ownerId, projectId);
    const row = rows.find((entry) => entry.id === snapshotId);
    if (!row?.batchId) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    await restoreSnapshots(access.project.ownerId, projectId, row.batchId);
    const documents = rows
      .filter((entry) => entry.batchId === row.batchId)
      .map((entry) => ({ documentId: entry.documentId, path: entry.path }));
    return NextResponse.json({ documents });
  } catch (e) {
    return errorResponse(e);
  }
}