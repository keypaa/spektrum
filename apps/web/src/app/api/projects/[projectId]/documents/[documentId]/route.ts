import { headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  requireProjectAccess,
  requireProjectSharingAccess,
  resolvePrincipal,
} from "@/lib/access";
import { assertSameOrigin } from "@spektrum/shared/http/guard";
import { loadWebEnv } from "@spektrum/shared/env";
import { errorResponse } from "@/auth/route-errors";
import { getRedis } from "@spektrum/shared/rate-limit";
import { renderChannel } from "@spektrum/shared/compile";
import { revisionHash } from "@spektrum/shared/revision";
import {
  DocumentPathError,
  ProjectNotFoundError,
  StaleDocumentError,
  deleteDocument,
  getDocumentByIdForProject,
  listRevisionDocuments,
  saveDocumentLegacy,
  YjsRoomError,
} from "@/lib/documents";

// PATCH  /api/projects/:projectId/documents/:documentId
//   body { content, baseUpdatedAt } -> { documentId, updatedAt, revisionHash }
//   409 { error: "conflict", document } on a stale baseline (spec §19.2)
// DELETE /api/projects/:projectId/documents/:documentId -> 204
const saveSchema = z.object({
  content: z.string().max(524_288),
  baseUpdatedAt: z.string().datetime(),
});

type Ctx = { params: Promise<{ projectId: string; documentId: string }> };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    assertSameOrigin(req, loadWebEnv().authUrl);
    const { projectId, documentId } = await ctx.params;
    if (!isUuid(projectId) || !isUuid(documentId)) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    const principal = await resolvePrincipal(await headers());
    const access = await requireProjectAccess(principal, projectId, "editor");
    const body = saveSchema.parse(await req.json());
    const result = await saveDocumentLegacy(
      access.project.ownerId,
      projectId,
      documentId,
      body.content,
      body.baseUpdatedAt,
    );
    return NextResponse.json(result);
  } catch (e) {
    const { projectId, documentId } = await ctx.params;
    if (e instanceof YjsRoomError) {
      // A room owns this text now; the legacy buffer must reload through the
      // collaboration path instead of overwriting an unprojected edit.
      return NextResponse.json(
        { error: "conflict", message: "document is backed by a live room" },
        { status: 409 },
      );
    }
    if (e instanceof StaleDocumentError) {
      // §11.0: the losing tab is told over SSE; it reloads and keeps its cursor.
      const revision = revisionHash(await listRevisionDocuments(projectId));
      await getRedis()
        .publish(
          renderChannel(projectId),
          JSON.stringify({ event: "conflict", revision, documentId }),
        )
        .catch(() => undefined);
      return NextResponse.json(
        { error: "conflict", document: e.current },
        { status: 409 },
      );
    }
    if (e instanceof ProjectNotFoundError) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    if (e instanceof DocumentPathError) {
      return NextResponse.json(
        { error: "bad_request", message: e.code },
        { status: 400 },
      );
    }
    return errorResponse(e);
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    assertSameOrigin(req, loadWebEnv().authUrl);
    const { projectId, documentId } = await ctx.params;
    if (!isUuid(projectId) || !isUuid(documentId)) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    const principal = await resolvePrincipal(await headers());
    const access = await requireProjectAccess(principal, projectId, "editor");
    // File deletion stays owner/member-only: a viewer or a link holder never
    // gets here even when the link resolves to an editor role.
    await requireProjectSharingAccess(principal, projectId);
    const existing = await getDocumentByIdForProject(projectId, documentId);
    if (!existing) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    await deleteDocument(access.project.ownerId, projectId, documentId);
    return new NextResponse(null, { status: 204 });
  } catch (e) {
    if (e instanceof ProjectNotFoundError) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    return errorResponse(e);
  }
}
