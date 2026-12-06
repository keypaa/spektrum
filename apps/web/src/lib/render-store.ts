// Server-side render reads (spec §11.2, §11.4). The project-scoped getters
// assume the caller already authorised the project through lib/access; the
// owner-scoped wrappers keep the old owner_id check for other callers.

import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@spektrum/db";
import { pdfRenders, projects } from "@spektrum/db/schema";
import { listRevisionDocuments } from "@spektrum/db/documents";
import { revisionHash } from "@spektrum/shared/revision";
import type { Diagnostic, ProjectStats } from "@spektrum/shared/compile";

function activeProject(projectId: string) {
  return and(eq(projects.id, projectId), isNull(projects.deletedAt));
}

async function isOwnedProject(userId: string, projectId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(activeProject(projectId), eq(projects.ownerId, userId)))
    .limit(1);
  return Boolean(row);
}

export async function getRenderForProject(
  projectId: string,
  revision: string,
): Promise<{ pdfKey: string; synctexKey: string | null } | null> {
  const [row] = await db
    .select({
      pdfKey: pdfRenders.pdfKey,
      synctexKey: pdfRenders.synctexKey,
    })
    .from(pdfRenders)
    .innerJoin(
      projects,
      and(eq(projects.id, pdfRenders.projectId), activeProject(projectId)),
    )
    .where(
      and(
        eq(pdfRenders.projectId, projectId),
        eq(pdfRenders.revisionHash, revision),
        eq(pdfRenders.status, "ok"),
      ),
    );
  return row?.pdfKey ? { pdfKey: row.pdfKey, synctexKey: row.synctexKey } : null;
}

/** Owner-scoped wrapper kept for callers outside the project surface. */
export async function getRender(
  userId: string,
  projectId: string,
  revision: string,
): Promise<{ pdfKey: string; synctexKey: string | null } | null> {
  if (!(await isOwnedProject(userId, projectId))) return null;
  return getRenderForProject(projectId, revision);
}

export interface LatestRender {
  revision: string;
  status: string;
  mainFile: string | null;
  stats: ProjectStats | null;
  diagnostics: Diagnostic[];
  durationMs: number;
  createdAt: Date;
  pdfUrl: string | null;
  lastOkRevision: string | null;
  isCurrent: boolean;
}

export async function getLatestRenderForProject(
  projectId: string,
): Promise<{ render: LatestRender; revisionHash: string } | null> {
  const rows = await db
    .select({
      revisionHash: pdfRenders.revisionHash,
      status: pdfRenders.status,
      mainFile: pdfRenders.mainFile,
      stats: pdfRenders.stats,
      diagnostics: pdfRenders.diagnostics,
      durationMs: pdfRenders.durationMs,
      createdAt: pdfRenders.createdAt,
    })
    .from(pdfRenders)
    .innerJoin(
      projects,
      and(eq(projects.id, pdfRenders.projectId), activeProject(projectId)),
    )
    .where(eq(pdfRenders.projectId, projectId))
    .orderBy(desc(pdfRenders.createdAt), desc(pdfRenders.id))
    .limit(100);

  if (rows.length === 0) return null;
  const hash = revisionHash(await listRevisionDocuments(projectId));
  // A newer failed render for an older revision must not mask a successful
  // render of the current documents — that would show a permanent "Failed"
  // banner and make manual recompiles look like they do nothing (the server
  // correctly treats the current revision as cached).
  const current = rows.find((row) => row.revisionHash === hash);
  const latest = current ?? rows[0]!;
  const lastOk =
    current?.status === "ok"
      ? current
      : rows.find((row) => row.status === "ok");

  return {
    render: {
      revision: latest.revisionHash,
      status: latest.status,
      mainFile: latest.mainFile,
      stats: latest.stats ?? null,
      diagnostics: latest.diagnostics ?? [],
      durationMs: latest.durationMs ?? 0,
      createdAt: latest.createdAt,
      pdfUrl: lastOk
        ? `/api/projects/${projectId}/render/${lastOk.revisionHash}/pdf`
        : null,
      lastOkRevision: lastOk?.revisionHash ?? null,
      isCurrent: current !== undefined,
    },
    revisionHash: hash,
  };
}

export async function getRenderLogForProject(
  projectId: string,
  revision: string,
): Promise<string | null> {
  const [row] = await db
    .select({ log: pdfRenders.log })
    .from(pdfRenders)
    .innerJoin(
      projects,
      and(eq(projects.id, pdfRenders.projectId), activeProject(projectId)),
    )
    .where(
      and(
        eq(pdfRenders.projectId, projectId),
        eq(pdfRenders.revisionHash, revision),
      ),
    );
  return row?.log ?? null;
}

/** Owner-scoped wrapper kept for callers outside the project surface. */
export async function getRenderLog(
  userId: string,
  projectId: string,
  revision: string,
): Promise<string | null> {
  if (!(await isOwnedProject(userId, projectId))) return null;
  return getRenderLogForProject(projectId, revision);
}

/** Owner-scoped wrapper kept for callers outside the project surface. */
export async function getLatestRender(
  userId: string,
  projectId: string,
): Promise<{ render: LatestRender; revisionHash: string } | null> {
  if (!(await isOwnedProject(userId, projectId))) return null;
  return getLatestRenderForProject(projectId);
}
