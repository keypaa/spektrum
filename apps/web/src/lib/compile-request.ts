import { and, eq } from "drizzle-orm";
import { db } from "@spektrum/db";
import { pdfRenders } from "@spektrum/db/schema";
import { currentRevisionKey } from "@spektrum/shared/compile";
import { BUDGETS, consume, getRedis } from "@spektrum/shared/rate-limit";
import { revisionHash } from "@spektrum/shared/revision";
import {
  getDocumentByPath,
  getDocumentByPathForProject,
  listRevisionDocuments,
} from "./documents";
import { getProject } from "./projects";
import type { ProjectAccess } from "./access";

export type CompileRequestResult =
  | { kind: "enqueued"; revision: string }
  | { kind: "cached"; revision: string }
  | { kind: "rate_limited"; retryAfterMs: number }
  | { kind: "not_found" };

/**
 * The compile enqueue policy, extracted from the route so the AI `compile`
 * tool shares the same cached/hourly/per-minute budget and Redis key.
 */
export async function enqueueProjectCompile(
  user: { id: string },
  projectId: string,
  mainFile: string,
  options: { force?: boolean } = {},
): Promise<CompileRequestResult> {
  const project = await getProject(user.id, projectId);
  if (!project) return { kind: "not_found" };

  const main = await getDocumentByPath(user.id, projectId, mainFile);
  if (!main) return { kind: "not_found" };

  return enqueueProjectCompileForProject(user.id, projectId, mainFile, options);
}

/**
 * Principal-aware variant: the access layer has already authorised this
 * visitor, so only the project and its main file are checked. Budget keys use
 * the visitor id, not the owner id.
 */
export async function enqueueProjectCompileForProject(
  principalId: string,
  projectId: string,
  mainFile: string,
  options: { force?: boolean } = {},
): Promise<CompileRequestResult> {
  return enqueueForProject(projectId, mainFile, principalId, options);
}

/**
 * The route-facing variant for members and link guests. `access` is the
 * already-verified ProjectAccess, so there is no owner-scoped getProject call.
 * Guests are budgeted under their own id (or the forwarded IP hop when an
 * anonymous guest has no stable id) — never under the project owner.
 */
export async function enqueueProjectCompileForPrincipal(
  access: ProjectAccess,
  mainFile: string,
  options: { force?: boolean; ipHop?: string | undefined } = {},
): Promise<CompileRequestResult> {
  const principal = access.principal;
  // Guest ids already carry the `guest-` prefix; anonymous guests fall back
  // to the client hop behind the proxy, never to the project owner's id.
  const identity =
    principal.kind === "guest"
      ? principal.id || `ip-${options.ipHop ?? "unknown"}`
      : principal.id;
  return enqueueForProject(access.project.id, mainFile, identity, options);
}

async function enqueueForProject(
  projectId: string,
  mainFile: string,
  identity: string,
  options: { force?: boolean } = {},
): Promise<CompileRequestResult> {
  const main = await getDocumentByPathForProject(projectId, mainFile);
  if (!main) return { kind: "not_found" };

  const revision = revisionHash(await listRevisionDocuments(projectId));

  const [cached] = await db
    .select({ id: pdfRenders.id })
    .from(pdfRenders)
    .where(
      and(
        eq(pdfRenders.projectId, projectId),
        eq(pdfRenders.revisionHash, revision),
        eq(pdfRenders.status, "ok"),
      ),
    );
  if (cached && !options.force) return { kind: "cached", revision };

  const hourly = await consume(`compileHourly:${identity}`, BUDGETS.compileHourly);
  if (!hourly.allowed) {
    return { kind: "rate_limited", retryAfterMs: hourly.retryAfterMs };
  }
  const limit = await consume(`compile:${identity}`, BUDGETS.compile);
  if (!limit.allowed) {
    return { kind: "rate_limited", retryAfterMs: limit.retryAfterMs };
  }

  await getRedis().set(currentRevisionKey(projectId), revision);
  // Compilation now happens in the browser against the WASM engine; there is
  // no BullMQ job to enqueue. The revision marker above still lets the client
  // detect that this compile was accepted for the current document state.
  return { kind: "enqueued", revision };
}
