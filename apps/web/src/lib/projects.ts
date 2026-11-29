import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@spektrum/db";
import { documents, folders, projects, projectMembers } from "@spektrum/db/schema";
import { BLANK_MAIN_TEX, EXAMPLE_MAIN_TEX } from "./templates";
import { deleteProjectChatImages } from "./ai/chat-store";
import {
  linkClaimsMatchProject,
  type LinkClaims,
  type Principal,
} from "./access";
import { flushProject } from "./yjs-store";

export interface ProjectRow {
  id: string;
  name: string;
  folderId: string | null;
  createdAt: Date;
  /** True for a project reached through membership rather than ownership. */
  shared?: boolean;
}

export interface ProjectSummary {
  id: string;
  name: string;
  mainDocumentId: string | null;
}

export type GeneralAccess = "invited" | "link";

export interface AccessibleProject extends ProjectSummary {
  generalAccess: GeneralAccess;
  /** Decision 23: only an owner/member may open the read-only Share dialog. */
  canShare: boolean;
}

const projectColumns = {
  id: projects.id,
  name: projects.name,
  mainDocumentId: projects.mainDocumentId,
  folderId: projects.folderId,
  createdAt: projects.createdAt,
  ownerId: projects.ownerId,
  generalAccess: projects.generalAccess,
  shareTokenHash: projects.shareTokenHash,
};

/**
 * Every project the principal can list: owned projects plus projects where
 * they hold a membership row. A link cookie grants access to one project by
 * URL, not a dashboard listing; guests only ever see their own link project.
 */
export async function listAccessibleProjects(
  principal: Principal,
): Promise<ProjectRow[]> {
  if (principal.kind === "guest") {
    const [row] = await db
      .select({
        id: projects.id,
        name: projects.name,
        folderId: projects.folderId,
        createdAt: projects.createdAt,
      })
      .from(projects)
      .where(
        and(
          eq(projects.id, principal.projectId),
          eq(projects.generalAccess, "link"),
          isNull(projects.deletedAt),
        ),
      )
      .limit(1);
    return row ? [{ ...row, shared: true }] : [];
  }

  const owned = await db
    .select({
      id: projects.id,
      name: projects.name,
      folderId: projects.folderId,
      createdAt: projects.createdAt,
    })
    .from(projects)
    .where(and(eq(projects.ownerId, principal.id), isNull(projects.deletedAt)));

  const memberRows = await db
    .select({
      id: projects.id,
      name: projects.name,
      folderId: projects.folderId,
      createdAt: projects.createdAt,
    })
    .from(projects)
    .innerJoin(
      projectMembers,
      eq(projectMembers.projectId, projects.id),
    )
    .where(
      and(
        eq(projectMembers.userId, principal.id),
        isNull(projects.deletedAt),
      ),
    );

  const byId = new Map<string, ProjectRow>();
  for (const row of owned) byId.set(row.id, { ...row, shared: false });
  for (const row of memberRows) {
    if (!byId.has(row.id)) byId.set(row.id, { ...row, shared: true });
  }
  return [...byId.values()].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  );
}

/** One visible project with its general-access mode, for RSC/route callers. */
export async function getProjectAccessible(
  principal: Principal,
  projectId: string,
  /** Verified LinkClaims from the request cookie; required for guests. */
  claims: LinkClaims | null = null,
): Promise<AccessibleProject | null> {
  const [row] = await db
    .select(projectColumns)
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
    .limit(1);
  if (!row) return null;

  let membership: { userId: string } | undefined;
  if (principal.kind === "guest") {
    // Trust only claims verified by the access layer: a rotated share token
    // must stop working even if a stale principal was resolved earlier.
    if (principal.projectId !== projectId || !linkClaimsMatchProject(claims, row)) {
      return null;
    }
  } else if (row.ownerId !== principal.id) {
    [membership] = await db
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.userId, principal.id),
        ),
      )
      .limit(1);
    // Decision 10: link visitors are not members. A signed-in visitor's link
    // cookie embeds their userId; verify it against the live token hash here
    // so /u/:id resolves the project instead of 404ing for a non-member.
    if (!membership && !linkClaimsMatchProject(claims, row, { userId: principal.id })) {
      return null;
    }
  }

  return {
    id: row.id,
    name: row.name,
    mainDocumentId: row.mainDocumentId,
    generalAccess: row.generalAccess,
    canShare:
      principal.kind !== "guest" &&
      (row.ownerId === principal.id || Boolean(membership)),
  };
}

export async function listProjects(ownerId: string): Promise<ProjectRow[]> {
  return db
    .select({
      id: projects.id,
      name: projects.name,
      folderId: projects.folderId,
      createdAt: projects.createdAt,
    })
    .from(projects)
    .where(and(eq(projects.ownerId, ownerId), isNull(projects.deletedAt)))
    .orderBy(desc(projects.createdAt));
}

/**
 * Create a project and seed its `main.tex` in one transaction, so a failed
 * seed leaves no project row behind. The caller sees a project that is either
 * fully usable or absent.
 */
export async function createProject(
  ownerId: string,
  name: string,
  template: "blank" | "example" = "blank",
): Promise<ProjectRow> {
  const content = template === "example" ? EXAMPLE_MAIN_TEX : BLANK_MAIN_TEX;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(projects)
      .values({ ownerId, name })
      .returning({
        id: projects.id,
        name: projects.name,
        folderId: projects.folderId,
        createdAt: projects.createdAt,
      });
    const [doc] = await tx
      .insert(documents)
      .values({ projectId: row!.id, path: "main.tex", kind: "tex", content })
      .returning({ id: documents.id });
    await tx
      .update(projects)
      .set({ mainDocumentId: doc!.id })
      .where(eq(projects.id, row!.id));
    return row!;
  });
}

/** The owning user's view of one project, or null if not visible to them. */
export async function getProject(
  ownerId: string,
  projectId: string,
): Promise<ProjectSummary | null> {
  const [row] = await db
    .select({
      id: projects.id,
      name: projects.name,
      mainDocumentId: projects.mainDocumentId,
    })
    .from(projects)
    .where(
      and(
        eq(projects.id, projectId),
        eq(projects.ownerId, ownerId),
        isNull(projects.deletedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function renameProject(ownerId: string, id: string, name: string): Promise<void> {
  await db
    .update(projects)
    .set({ name })
    .where(and(eq(projects.id, id), eq(projects.ownerId, ownerId)));
}

/**
 * Duplicate a project's documents. Text content is copied; `blob_key` is not
 * (Phase 2 has no binary documents — see Appendix D). The duplicate's
 * `main_document_id` points at the copy of the source's main document.
 */
export async function duplicateProject(
  ownerId: string,
  id: string,
  name: string,
): Promise<ProjectRow> {
  const [source] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.ownerId, ownerId)))
    .limit(1);
  if (!source) throw new Error("project not found");

  // Project any live room text before copying: a socket's update can be
  // durable in yjs_updates while documents.content still holds older text.
  await flushProject(id);

  const sourceDocs = await db
    .select({
      path: documents.path,
      kind: documents.kind,
      content: documents.content,
    })
    .from(documents)
    .where(eq(documents.projectId, id));

  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(projects)
      .values({ ownerId, name })
      .returning({
        id: projects.id,
        name: projects.name,
        folderId: projects.folderId,
        createdAt: projects.createdAt,
      });
    let mainDocumentId: string | null = null;
    for (const doc of sourceDocs) {
      const [copy] = await tx
        .insert(documents)
        .values({
          projectId: row!.id,
          path: doc.path,
          kind: doc.kind,
          content: doc.content,
        })
        .returning({ id: documents.id });
      if (doc.path === "main.tex") mainDocumentId = copy!.id;
    }
    await tx
      .update(projects)
      .set({ mainDocumentId })
      .where(eq(projects.id, row!.id));
    return row!;
  });
}

export async function softDeleteProject(ownerId: string, id: string): Promise<void> {
  const [row] = await db
    .update(projects)
    .set({ deletedAt: new Date() })
    .where(and(eq(projects.id, id), eq(projects.ownerId, ownerId)))
    .returning({ id: projects.id });
  // Only the owner's project loses its chat attachment blobs; a cross-tenant
  // no-op must not touch another owner's storage.
  if (row) await deleteProjectChatImages(id);
}

export async function createFolder(ownerId: string, name: string): Promise<string> {
  const [row] = await db.insert(folders).values({ ownerId, name }).returning({ id: folders.id });
  return row!.id;
}

export async function projectName(ownerId: string, id: string): Promise<string> {
  const [row] = await db
    .select({ name: projects.name })
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.ownerId, ownerId)))
    .limit(1);
  return row?.name ?? "New Project";
}
