// GET /api/projects/:projectId/export — one Prism project as a .zip (spec §13.3).
//
// Ownership failure is a 404, never a 403: a 403 would confirm the project
// exists for someone else.
import { NextRequest, NextResponse } from "next/server";
import { ForbiddenError, requireUser, UnauthorizedError } from "@/auth/session";
import { requireProjectAccess } from "@/lib/access";
import { BUDGETS, consume } from "@spektrum/shared/rate-limit";
import { errorResponse } from "@/auth/route-errors";
import { flushProject } from "@/lib/yjs-store";
import {
  buildProjectExport,
  buildProjectExportForPrincipal,
  ExportTooLargeError,
} from "@/lib/export/build-export";

export const runtime = "nodejs";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** ASCII fallback + `filename*` so non-ASCII names survive. */
function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/["\r\n]/g, "").replace(/[^\x20-\x7e]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ projectId: string }> },
) {
  try {
    // Session first: a link cookie never turns an anonymous visitor into an
    // export caller. Registered callers carry the session shape into the
    // access layer; resolvePrincipal is not consulted on this route.
    const user = await requireUser();
    const principal = { kind: "user" as const, id: user.id, role: user.role };
    const { allowed, retryAfterMs } = await consume(
      `export:${user.id}`,
      BUDGETS.export,
    );
    if (!allowed) {
      return NextResponse.json(
        { error: "rate_limited" },
        {
          status: 429,
          headers: { "retry-after": String(Math.ceil(retryAfterMs / 1000)) },
        },
      );
    }

    const { projectId } = await ctx.params;
    if (!UUID_RE.test(projectId)) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    let access;
    try {
      access = await requireProjectAccess(principal, projectId, "viewer");
    } catch (e) {
      // Never confirm that somebody else's project exists.
      if (e instanceof ForbiddenError || e instanceof UnauthorizedError) {
        return NextResponse.json({ error: "not_found" }, { status: 404 });
      }
      throw e;
    }
    await flushProject(projectId);
    const zip =
      access.role === "owner"
        ? await buildProjectExport(user.id, projectId)
        : await buildProjectExportForPrincipal(principal, projectId);
    if (!zip) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }

    return new NextResponse(zip.bytes as unknown as BodyInit, {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": contentDisposition(zip.fileName),
        "content-length": String(zip.bytes.byteLength),
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    if (e instanceof ExportTooLargeError) {
      return NextResponse.json(
        {
          error: "too_large",
          message:
            "This project is too large to export in one archive. Export the projects individually.",
        },
        { status: 413 },
      );
    }
    return errorResponse(e);
  }
}