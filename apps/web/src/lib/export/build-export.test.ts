// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@spektrum/db";
import { documents, projects, projectMembers, users } from "@spektrum/db/schema";
import * as Y from "yjs";
import { ROOM_TEXT_KEY } from "../collab-room";
import { appendUpdate, flushProject, loadRoom } from "../yjs-store";
import type { Principal } from "../access";
import {
  buildAllExport,
  buildProjectExport,
  buildProjectExportForPrincipal,
  ExportTooLargeError,
  uniqueSegments,
} from "./build-export";
import { readZip } from "../import/zip";

const run = Math.random().toString(36).slice(2, 10);
const userId = `exp-${run}`;
let projectId = "";
beforeAll(async () => {
  await db.insert(users).values({ id: userId, email: `exp-${run}@test.local`, name: "E" });
  const [p] = await db.insert(projects).values({ ownerId: userId, name: "Exp Project" }).returning({ id: projects.id });
  projectId = p!.id;
  await db.insert(documents).values([
    { projectId, path: "main.tex", kind: "tex", content: "\\documentclass{article}\n" },
    { projectId, path: "refs.bib", kind: "bib", content: "@article{k}\n" },
  ]);
});
afterAll(async () => { await db.delete(users).where(eq(users.id, userId)); await pool.end(); });

describe("buildProjectExport", () => {
  it("zips the user files plus spektrum-export.json", async () => {    const out = (await buildProjectExport(userId, projectId))!;
    expect(out.fileName).toBe("Exp Project.zip");
    const paths = readZip(out.bytes).map((e) => e.path);
    expect(paths).toContain("Exp Project/main.tex");
    expect(paths).toContain("Exp Project/spektrum-export.json");
  });

  it("returns null for another owner", async () => {
    expect(await buildProjectExport("nobody", projectId)).toBeNull();
  });

  it("refuses an export above the byte cap instead of exhausting memory", async () => {
    await db.insert(documents).values({
      projectId,
      path: "huge.tex",
      kind: "tex",
      // Incompressible so readZip's ratio guard (used by other tests in this
      // file) does not reject an archive that merely contains this document.
      content: Array.from({ length: 2048 }, () => crypto.randomUUID()[0]).join(""),
    });
    await expect(
      buildProjectExport(userId, projectId, { maxBytes: 1024 }),
    ).rejects.toBeInstanceOf(ExportTooLargeError);
  });
});

describe("export after a remote edit", () => {
  it("contains the merged Yjs text once the barrier has run", async () => {
    const marker = crypto.randomUUID().slice(0, 8);
    const [doc] = await db
      .insert(documents)
      .values({
        projectId,
        path: `barrier-${marker}.tex`,
        kind: "tex",
        content: "stale text",
      })
      .returning({ id: documents.id });
    await loadRoom(projectId, doc!.id);
    // A remote socket has persisted its update; its compaction batch has not
    // run, so only yjs_updates holds the new text right now.
    const remote = new Y.Doc();
    remote.getText(ROOM_TEXT_KEY).insert(0, `merged ${marker}`);
    await appendUpdate(projectId, doc!.id, Y.encodeStateAsUpdate(remote));

    await flushProject(projectId);
    const out = (await buildProjectExport(userId, projectId))!;
    const entry = readZip(out.bytes).find((e) => e.path.endsWith(`barrier-${marker}.tex`));
    expect(new TextDecoder().decode(entry!.data)).toContain(`merged ${marker}`);
  });
});

describe("member-project export", () => {
  it("buildProjectExportForPrincipal and buildAllExport include a shared project", async () => {
    const [owner] = await db
      .insert(users)
      .values({ id: `exp-owner-${run}`, email: `exp-owner-${run}@test.local`, name: "EO" })
      .returning({ id: users.id });
    const [shared] = await db
      .insert(projects)
      .values({ ownerId: owner!.id, name: `Shared ${run}` })
      .returning({ id: projects.id });
    await db.insert(projectMembers).values({
      projectId: shared!.id,
      userId,
      role: "viewer",
    });
    await db.insert(documents).values({
      projectId: shared!.id,
      path: `shared-${run}.tex`,
      kind: "tex",
      content: "from a member project",
    });
    const principal: Principal = { kind: "user", id: userId, role: "member" };

    const one = await buildProjectExportForPrincipal(principal, shared!.id);
    expect(one).not.toBeNull();
    expect(readZip(one!.bytes).map((e) => e.path)).toContain(
      `Shared ${run}/shared-${run}.tex`,
    );

    const all = await buildAllExport(principal);
    expect(readZip(all.bytes).map((e) => e.path)).toContain(
      `Shared ${run}/shared-${run}.tex`,
    );
    await db.delete(users).where(eq(users.id, owner!.id));
  });

  it("buildAllExport honours an already-listed project set without re-listing", async () => {
    const principal: Principal = { kind: "user", id: userId, role: "member" };
    const [other] = await db
      .insert(projects)
      .values({ ownerId: userId, name: `Other ${run}` })
      .returning({ id: projects.id });
    await db.insert(documents).values({
      projectId: other!.id,
      path: `unlisted-${run}.tex`,
      kind: "tex",
      content: "must not be listed twice",
    });
    const selected = [
      {
        id: (await db
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.ownerId, userId))
          .limit(1))[0]!.id,
        name: "Exp Project",
        folderId: null,
        createdAt: new Date(),
      },
    ];
    const all = await buildAllExport(principal, {}, selected);
    const paths = readZip(all.bytes).map((entry) => entry.path);
    expect(paths).toContain("Exp Project/main.tex");
    expect(paths.some((path) => path.includes(`unlisted-${run}.tex`))).toBe(false);
  });
});

describe("uniqueSegments", () => {
  it("gives two projects with the same sanitised name different directories", () => {
    // `a/b` and `a-b` both sanitise to `a-b`; a zip is keyed by path, so the
    // second project would overwrite the first one's files.
    const segments = uniqueSegments(["a/b", "a-b", "a-b"]);
    expect(segments).toEqual(["a-b", "a-b-2", "a-b-3"]);
    expect(new Set(segments).size).toBe(3);
  });
});