// GET/PATCH /api/projects/:projectId/sharing — design §2 and decision 23.
// Registered owner/member only; the decrypted link is owner-only and link
// holders (guests or registered non-members) are denied with 403.
import { cookies, headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { assertSameOrigin } from "@spektrum/shared/http/guard";
import { loadWebEnv } from "@spektrum/shared/env";
import { ForbiddenError } from "@/auth/session";
import { errorResponse } from "@/auth/route-errors";
import {
  LINK_ACCESS_COOKIE,
  requireProjectSharingAccess,
  resolvePrincipal,
} from "@/lib/access";
import { getSharingState, setGeneralAccess } from "@/lib/share-tokens";

const patchSchema = z.object({ generalAccess: z.enum(["invited", "link"]) });

type Context = { params: Promise<{ projectId: string }> };

export async function GET(_req: NextRequest, ctx: Context) {
  try {
    const { projectId } = await ctx.params;
    const principal = await resolvePrincipal(await headers());
    const access = await requireProjectSharingAccess(principal, projectId);
    const state = await getSharingState(access.project.id, access.role === "owner");
    if (!state) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json(state);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PATCH(req: NextRequest, ctx: Context) {
  try {
    assertSameOrigin(req, loadWebEnv().authUrl);
    const { projectId } = await ctx.params;
    const principal = await resolvePrincipal(await headers());
    const access = await requireProjectSharingAccess(principal, projectId);
    if (access.role !== "owner") throw new ForbiddenError("project_access");
    const { generalAccess } = patchSchema.parse(await req.json());
    const result = await setGeneralAccess(access.project.id, generalAccess);

    // The hash/ciphertext change already invalidates outstanding cookies on
    // the next request; deleting the cookie here keeps the browser tidy too.
    (await cookies()).delete(LINK_ACCESS_COOKIE);
    return NextResponse.json(result);
  } catch (e) {
    return errorResponse(e);
  }
}
