import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { assertSameOrigin } from "@spektrum/shared/http/guard";
import { loadWebEnv } from "@spektrum/shared/env";
import { ForbiddenError } from "@/auth/session";
import { errorResponse } from "@/auth/route-errors";
import { requireProjectSharingAccess, resolvePrincipal } from "@/lib/access";
import {
  countContributors,
  createMessage,
  listMessages,
  TEAM_CHAT_MAX_LIMIT,
} from "@/lib/team-chat";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createSchema = z.object({
  body: z.string().trim().min(1).max(4000),
});

const listSchema = z.object({
  before: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(TEAM_CHAT_MAX_LIMIT).optional(),
});

/**
 * Team chat is for registered owner/members only, and only exists when the
 * project has at least two contributors. The project id is always taken from
 * the verified access result — never from the request body.
 */
async function teamAccess(rawProjectId: string) {
  if (!UUID_RE.test(rawProjectId)) {
    throw new ForbiddenError("project");
  }
  const principal = await resolvePrincipal(await headers());
  const access = await requireProjectSharingAccess(principal, rawProjectId);
  if ((await countContributors(access.project.id)) < 2) {
    throw new ForbiddenError("team_chat");
  }
  return access;
}

export async function GET(
  req: Request,
  ctx: { params: Promise<{ projectId: string }> },
): Promise<NextResponse> {
  try {
    const { projectId } = await ctx.params;
    const access = await teamAccess(projectId);
    const query = listSchema.parse(
      Object.fromEntries(new URL(req.url).searchParams),
    );
    return NextResponse.json({
      messages: await listMessages({ projectId: access.project.id, ...query }),
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(
  req: Request,
  ctx: { params: Promise<{ projectId: string }> },
): Promise<NextResponse> {
  try {
    assertSameOrigin(req, loadWebEnv().authUrl);
    const { projectId } = await ctx.params;
    const access = await teamAccess(projectId);
    const { body } = createSchema.parse(await req.json());
    const message = await createMessage({
      projectId: access.project.id,
      userId: access.principal.id,
      body,
    });
    return NextResponse.json({ message }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
