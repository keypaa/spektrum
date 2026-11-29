import { notFound, redirect } from "next/navigation";
import { headers } from "next/headers";
import { eq } from "drizzle-orm";
import type { ReactElement } from "react";
import { db } from "@spektrum/db";
import { projectMembers, users } from "@spektrum/db/schema";
import { ForbiddenError, UnauthorizedError } from "@/auth/session";
import { getLlmKeyStatus } from "@/auth/llm-key";
import { loadWebEnv } from "@spektrum/shared/env";
import {
  isGuestPrincipal,
  linkClaimsFromHeaders,
  requireProjectAccess,
  requireProjectSharingAccess,
  resolvePrincipal,
} from "@/lib/access";
import { countContributors } from "@/lib/team-chat";
import { getProjectAccessible, listAccessibleProjects } from "@/lib/projects";
import {
  getDocumentByIdForProject,
  getDocumentByPathForProject,
  listDocumentRecords,
} from "@/lib/documents";
import { EditorClient } from "./editor-client";
import { getLatestRenderForProject } from "@/lib/render-store";

export default async function EditorPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ p?: string }>;
}): Promise<ReactElement> {
  const requestHeaders = await headers();
  const principal = await resolvePrincipal(requestHeaders);
  const claims = linkClaimsFromHeaders(requestHeaders);
  const { projectId } = await params;
  const { p } = await searchParams;

  let role;
  try {
    ({ role } = await requireProjectAccess(principal, projectId, "viewer"));
  } catch (e) {
    if (e instanceof UnauthorizedError) redirect("/login");
    if (e instanceof ForbiddenError) notFound();
    throw e;
  }

  const project = await getProjectAccessible(principal!, projectId, claims);
  if (!project) notFound();

  // Decision 9: rooms are lazy — a solo project keeps the legacy autosave path.
  // Link mode already grants shared access; an invited-only project needs at
  // least one project_members row. Short-circuiting link mode avoids an extra
  // query for link guests (who have no users-by-id profile lookup either).
  let collabEnabled = project.generalAccess === "link";
  if (!collabEnabled) {
    const [member] = await db
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, projectId))
      .limit(1);
    collabEnabled = Boolean(member);
  }
  // Team chat is hidden for solo projects and link holders. The API repeats
  // both checks, so a direct URL request is denied even when the tab is hidden.
  const teamChatEnabled = (await countContributors(projectId)) >= 2;
  let canPostTeamChat = false;
  if (teamChatEnabled) {
    try {
      await requireProjectSharingAccess(principal, projectId);
      canPostTeamChat = true;
    } catch {
      // A link guest or registered non-member has no composer.
    }
  }
  // The role comes from requireProjectAccess above, which resolves it from the
  // request's principal. A viewer may watch a room but never mutate it.
  const readOnly = role === "viewer";

  const documents = await listDocumentRecords(projectId);
  // Initial document: ?p= if it exists, else the main document's path, else
  // the first .tex, else the first document.
  const initialPath =
    (p && documents.some((d) => d.path === p) ? p : undefined) ??
    (project.mainDocumentId
      ? documents.find((d) => d.id === project.mainDocumentId)?.path
      : undefined) ??
    documents.find((d) => d.kind === "tex")?.path ??
    documents[0]?.path ??
    null;

  const initialDocument = initialPath
    ? ((await getDocumentByPathForProject(projectId, initialPath)) ??
      (await getDocumentByIdForProject(projectId, project.mainDocumentId ?? "")))
    : null;

  const initialRender = await getLatestRenderForProject(projectId);
  const mainFilePath =
    documents.find((d) => d.id === project.mainDocumentId)?.path ??
    initialPath ??
    "";

  const guest = isGuestPrincipal(principal!);
  let user: { name: string; email?: string };
  let aiEnabled = false;
  if (guest) {
    // No LLM key lookup and no users-by-id profile for an anonymous link
    // visitor: they have no account row to read.
    user = { name: principal!.kind === "guest" ? principal!.displayName : "Guest" };
  } else {
    const userId = principal!.kind === "user" ? principal!.id : "";
    const keyStatus = await getLlmKeyStatus(userId);
    aiEnabled =
      keyStatus.configured ||
      (principal!.kind === "user" &&
        principal!.role === "owner" &&
        Boolean(loadWebEnv().llmApiKey));
    const [profile] = await db
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    user = profile?.email
      ? { name: profile.name ?? profile.email, email: profile.email }
      : { name: profile?.name ?? userId };
  }

  return (
    <EditorClient
      project={{ id: project.id, name: project.name }}
      projects={(await listAccessibleProjects(principal!)).map(({ id, name }) => ({ id, name }))}
      documents={documents}
      initialDocument={initialDocument}
      mainFilePath={mainFilePath}
      initialRender={
        initialRender
          ? {
              isCurrent: initialRender.render.isCurrent,
              status: initialRender.render.status,
              revision: initialRender.render.revision,
              pdfUrl: initialRender.render.pdfUrl,
              lastOkRevision: initialRender.render.lastOkRevision,
              mainFile: initialRender.render.mainFile,
              durationMs: initialRender.render.durationMs,
              diagnostics: initialRender.render.diagnostics,
              stats: initialRender.render.stats,
            }
          : null
      }
      user={user}
      canManage={role === "owner"}
      canInvite={project.canShare}
      collabEnabled={collabEnabled}
      role={role}
      readOnly={readOnly}
      aiEnabled={aiEnabled}
      teamChatEnabled={teamChatEnabled}
      canPostTeamChat={canPostTeamChat}
    />
  );
}
