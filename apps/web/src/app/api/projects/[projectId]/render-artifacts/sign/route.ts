// POST /api/projects/:projectId/render-artifacts/sign — project-scoped render
// signing. A link guest may compile, but render objects must live under the
// *project owner's* scope so commitRenderForPrincipal can validate the keys
// with assertScopedKey(ownerId, "render", key) after the upload.
//
// /api/uploads/sign is deliberately unchanged: it remains the owner-scoped
// session route for every other upload kind.
import { headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/auth/session";
import { requireProjectAccess, resolvePrincipal, type Principal } from "@/lib/access";
import { errorResponse } from "@/auth/route-errors";
import { assertSameOrigin } from "@spektrum/shared/http/guard";
import { loadWebEnv } from "@spektrum/shared/env";
import { presignUpload } from "@spektrum/storage";
import { scopedKey } from "@/lib/upload/scoped-key";
import { consumeStorageQuota, MAX_UPLOAD_BYTES } from "@/lib/upload/quotas";

export const runtime = "nodejs";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXT = /^[a-z0-9]{1,16}$/;

// Only render artifacts may be signed here; other kinds go through the
// unchanged /api/uploads/sign route.
const signBodySchema = z.object({
  kind: z.literal("render"),
  ext: z.string().regex(EXT),
  contentType: z.string().min(1).max(255).regex(/^[\x20-\x7e]+$/),
  sizeBytes: z.number().int().positive(),
});

function forwardedHop(req: NextRequest): string | undefined {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip")?.trim() ||
    undefined
  );
}

/** Guests are charged under their own id/IP; the owner never pays for them. */
function quotaIdentity(
  principal: Principal,
  hop: string | undefined,
): string {
  if (principal.kind === "guest") {
    // Guest ids are already `guest-<fingerprint>` (see resolvePrincipal).
    return principal.id ? principal.id : `ip-${hop ?? "unknown"}`;
  }
  return principal.id;
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ projectId: string }> },
) {
  try {
    let principal: Principal;
    try {
      const user = await requireUser();
      // Registered callers use the session identity; global roles never grant
      // project access on their own.
      principal = { kind: "user", id: user.id, role: user.role };
    } catch (error) {
      const fromLink = await resolvePrincipal(await headers());
      if (!fromLink) throw error;
      principal = fromLink;
    }
    assertSameOrigin(req, loadWebEnv().authUrl);

    const { projectId } = await ctx.params;
    if (!UUID_RE.test(projectId)) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }

    // Viewers may compile and download renders (decision 3). Render keys are
    // owner-scoped, so signing one grants no document mutation ability.
    const access = await requireProjectAccess(principal, projectId, "viewer");
    const body = signBodySchema.parse(await req.json());
    const maxBytes = MAX_UPLOAD_BYTES.render;
    if (body.sizeBytes > maxBytes) {
      return NextResponse.json({ error: "too_large" }, { status: 413 });
    }

    const quota = await consumeStorageQuota(
      quotaIdentity(principal, forwardedHop(req)),
      body.sizeBytes,
    );
    if (!quota.allowed) {
      return NextResponse.json(
        { error: "rate_limited" },
        {
          status: 429,
          headers: {
            "retry-after": String(Math.max(1, Math.ceil(quota.retryAfterMs / 1000))),
          },
        },
      );
    }

    // ownerId comes from the verified project row, never from the caller.
    const key = scopedKey(access.project.ownerId, "render", body.ext);
    const { url, headers: signedHeaders, expiresAt } = await presignUpload({
      bucket: "pdf",
      key,
      contentType: body.contentType,
      maxBytes,
    });
    return NextResponse.json(
      { key, url, headers: signedHeaders, expiresAt: expiresAt.toISOString() },
      { status: 201 },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
