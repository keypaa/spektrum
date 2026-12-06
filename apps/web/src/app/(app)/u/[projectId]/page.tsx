import { notFound, redirect } from "next/navigation";
import { headers } from "next/headers";
import { eq } from "drizzle-orm";
import type { ReactElement } from "react";
import { db } from "@spektrum/db";
import { users } from "@spektrum/db/schema";
import { ForbiddenError, UnauthorizedError } from "@/auth/session";
import { getLlmKeyStatus } from "@/auth/llm-key";
import { loadWebEnv } from "@spektrum/shared/env";
import {
  isGuestPrincipal,
  linkClaimsFromHeaders,
  requireProjectAccess,
  resolvePrincipal,
} from "@/lib/access";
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

  // The role comes from requireProjectAccess above, which resolves it from the
  // request's principal. A viewer may watch but never mutate.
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
      role={role}
      readOnly={readOnly}
      aiEnabled={aiEnabled}
    />
  );
}
