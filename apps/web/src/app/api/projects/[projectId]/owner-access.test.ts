// @vitest-environment node
// Regression: every project route rewired to requireProjectAccess must still
// let the OWNER through with the full set of permissions they had before the
// access layer existed. The owner session is the only thing mocked; access,
// documents, exports and the render store all run against the real code.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@spektrum/db";
import { documents, pdfRenders, projects, users } from "@spektrum/db/schema";
import { loadWebEnv } from "@spektrum/shared/env";

const ids = vi.hoisted(() => ({
  owner: "owner-access-owner",
}));

const mocks = vi.hoisted(() => ({
  session: null as null | { user: { id: string; email: string; role: string } },
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/auth/auth", () => ({
  auth: { api: { getSession: async () => mocks.session } },
}));
vi.mock("@/lib/compile-request", () => ({
  enqueueProjectCompileForPrincipal: async () => ({
    kind: "cached",
    revision: "a".repeat(64),
  }),
}));
vi.mock("@spektrum/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spektrum/storage")>();
  return {
    ...actual,
    getObject: async () => ({ body: Buffer.from("pdf-bytes"), size: 9 }),
    getObjectRange: async () => ({
      body: new Blob([new Uint8Array(9)]).stream(),
      size: 9,
    }),
  };
});

import { GET as getTree } from "./tree/route";
import { GET as getDocument, POST as createDocumentRoute } from "./documents/route";
import { DELETE as deleteDocumentRoute, PATCH as saveDocumentRoute } from "./documents/[documentId]/route";
import { GET as downloadDocument } from "./documents/[documentId]/download/route";
import { POST as renameDocumentRoute } from "./documents/[documentId]/rename/route";
import { GET as listSnapshotsRoute } from "./snapshots/route";
import { GET as getLatestRenderRoute } from "./render/latest/route";
import { GET as getRenderLogRoute } from "./render/[revision]/log/route";
import { GET as getRenderPdfRoute } from "./render/[revision]/pdf/route";
import { GET as getRenderSynctexRoute } from "./render/[revision]/synctex/route";
import { POST as compileRoute } from "./compile/route";
import { GET as exportProjectRoute } from "./export/route";
import { GET as exportAllRoute } from "../export/route";

const origin = loadWebEnv().authUrl;
const REVISION = "a".repeat(64);

async function makeProject(): Promise<{ projectId: string; documentId: string; updatedAt: string }> {
  const projectId = crypto.randomUUID();
  await db.insert(projects).values({ id: projectId, ownerId: ids.owner, name: "Owner project" });
  const [doc] = await db
    .insert(documents)
    .values({ projectId, path: "main.tex", kind: "tex", content: "\\documentclass{article}" })
    .returning({ id: documents.id, updatedAt: documents.updatedAt });
  await db.insert(pdfRenders).values({
    projectId,
    revisionHash: REVISION,
    status: "ok",
    pdfKey: `pdf/${projectId}/${REVISION}.pdf`,
    synctexKey: `pdf/${projectId}/${REVISION}.synctex`,
    mainFile: "main.tex",
    log: "compiled",
  });
  return { projectId, documentId: doc!.id, updatedAt: doc!.updatedAt.toISOString() };
}

function req(method: string, url: string, body?: unknown): never {
  return new Request(url, {
    method,
    headers: { origin, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }) as never;
}

beforeAll(async () => {
  await db.insert(users).values({
    id: ids.owner,
    email: `${ids.owner}@test.local`,
    name: "Owner",
    role: "owner",
  });
  mocks.session = { user: { id: ids.owner, email: `${ids.owner}@test.local`, role: "owner" } };
});

afterAll(async () => {
  await db.delete(users).where(eq(users.id, ids.owner));
  await pool.end();
});

describe("owner keeps full access on every rewired project route", () => {
  it("tree, documents reads and creates, download and snapshots", async () => {
    const { projectId, documentId } = await makeProject();
    const base = `http://localhost:3000/api/projects/${projectId}`;
    const ctx = (extra: Record<string, string> = {}) => ({
      params: Promise.resolve({ projectId, documentId, ...extra }),
    });

    expect((await getTree(req("GET", `${base}/tree`), ctx())).status).toBe(200);
    expect((await getDocument(req("GET", `${base}/documents?path=main.tex`), ctx())).status).toBe(200);
    expect(
      (await createDocumentRoute(req("POST", `${base}/documents`, { path: "extra.tex" }), ctx())).status,
    ).toBe(201);
    expect(
      (await downloadDocument(req("GET", `${base}/documents/${documentId}/download`), ctx())).status,
    ).toBe(200);
    expect((await listSnapshotsRoute(req("GET", `${base}/snapshots`), ctx())).status).toBe(200);
  });

  it("saves, renames and deletes documents", async () => {
    const { projectId, documentId, updatedAt } = await makeProject();
    const base = `http://localhost:3000/api/projects/${projectId}`;
    const ctx = { params: Promise.resolve({ projectId, documentId }) };

    const saved = await saveDocumentRoute(
      req("PATCH", `${base}/documents/${documentId}`, {
        content: "edited by the owner",
        baseUpdatedAt: updatedAt,
      }),
      ctx,
    );
    expect(saved.status).toBe(200);

    const renamed = await renameDocumentRoute(
      req("POST", `${base}/documents/${documentId}/rename`, { path: "renamed.tex" }),
      ctx,
    );
    expect(renamed.status).toBe(200);

    expect(
      (await deleteDocumentRoute(req("DELETE", `${base}/documents/${documentId}`), ctx)).status,
    ).toBe(204);
  });

  it("reads renders and compiles", async () => {
    const { projectId } = await makeProject();
    const base = `http://localhost:3000/api/projects/${projectId}`;
    const ctx = { params: Promise.resolve({ projectId, revision: REVISION }) };

    expect((await getLatestRenderRoute(req("GET", `${base}/render/latest`), ctx)).status).toBe(200);
    expect((await getRenderLogRoute(req("GET", `${base}/render/${REVISION}/log`), ctx)).status).toBe(200);
    expect((await getRenderPdfRoute(req("GET", `${base}/render/${REVISION}/pdf`), ctx)).status).toBe(200);
    expect((await getRenderSynctexRoute(req("GET", `${base}/render/${REVISION}/synctex`), ctx)).status).toBe(200);
    expect(
      (await compileRoute(req("POST", `${base}/compile`, { mainFile: "main.tex" }), {
        params: Promise.resolve({ projectId }),
      })).status,
    ).toBe(200);
  });

  it("exports one project and all projects", async () => {
    const { projectId } = await makeProject();
    expect(
      (await exportProjectRoute(req("GET", `http://localhost:3000/api/projects/${projectId}/export`), {
        params: Promise.resolve({ projectId }),
      })).status,
    ).toBe(200);
    expect((await exportAllRoute(req("GET", "http://localhost:3000/api/projects/export"))).status).toBe(200);
  });
});
