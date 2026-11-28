// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const PROJECT_ID = "00000000-0000-4000-8000-000000000000";
const state = vi.hoisted(() => ({
  principal: null as null | Record<string, unknown>,
  denied: false,
  needed: [] as string[],
  redirects: [] as string[],
  keyStatusCalls: [] as string[],
  dbSelectCalls: 0,
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => { state.redirects.push(url); throw new Error("REDIRECT:" + url); },
  notFound: () => { throw new Error("NOT_FOUND"); },
}));

vi.mock("@/auth/session", async (io) => {
  const actual = await io<typeof import("@/auth/session")>();
  return { ...actual, requireUser: vi.fn(async () => { throw new actual.UnauthorizedError(); }) };
});

vi.mock("@/lib/access", async () => {
  const { UnauthorizedError, ForbiddenError } = await import("@/auth/session");
  return {
    resolvePrincipal: async () => state.principal,
    requireProjectAccess: async (_p: unknown, _id: string, needed: string) => {
      state.needed.push(needed);
      if (state.denied) throw new ForbiddenError("project_access");
      if (!state.principal) throw new UnauthorizedError();
      return { principal: state.principal, project: { id: PROJECT_ID, ownerId: "owner-1" }, role: "editor" };
    },
    requireProjectSharingAccess: async () => { throw new ForbiddenError("sharing"); },
    isGuestPrincipal: (principal: { kind: string }) => principal.kind === "guest",
  };
});

vi.mock("@/lib/projects", () => ({
  getProjectAccessible: vi.fn(async () => ({
    id: PROJECT_ID, name: "Shared Project", mainDocumentId: "doc-1", generalAccess: "link",
  })),
  listAccessibleProjects: vi.fn(async () => [{ id: PROJECT_ID, name: "Shared Project" }]),
}));

vi.mock("@/lib/documents", () => ({
  listDocumentRecords: vi.fn(async () => [
    { id: "doc-1", path: "main.tex", kind: "tex", content: "hello", blobKey: null, updatedAt: "2026-01-01T00:00:00Z" },
  ]),
  getDocumentByPathForProject: vi.fn(async () => ({
    id: "doc-1", path: "main.tex", kind: "tex", content: "hello", blobKey: null, updatedAt: "2026-01-01T00:00:00Z",
  })),
  getDocumentByIdForProject: vi.fn(async () => null),
}));

vi.mock("@/lib/render-store", () => ({ getLatestRenderForProject: vi.fn(async () => null) }));
vi.mock("@/auth/llm-key", () => ({ getLlmKeyStatus: vi.fn(async (id: string) => { state.keyStatusCalls.push(id); return { configured: false }; }) }));
vi.mock("@spektrum/shared/env", async (io) => ({
  ...(await io<typeof import("@spektrum/shared/env")>()),
  loadWebEnv: () => ({ llmApiKey: "" }),
}));
vi.mock("@spektrum/db", () => ({
  db: {
    select: () => {
      state.dbSelectCalls += 1;
      return { from: () => ({ where: () => ({ limit: async () => [{ name: "Ada Lovelace" }] }) }) };
    },
  },
}));

vi.mock("./editor-client", () => ({
  EditorClient: (props: { user: { name: string; email?: string }; documents: Array<{ content: string | null }>; aiEnabled: boolean }) => (
    <div
      data-testid="editor-client"
      data-user={props.user.name}
      data-email={props.user.email ?? ""}
      data-documents={props.documents.length}
      data-content={props.documents[0]?.content ?? ""}
      data-ai={String(props.aiEnabled)}
    />
  ),
}));

import EditorPage from "./page";
import { listDocumentRecords } from "@/lib/documents";

const page = () => EditorPage({
  params: Promise.resolve({ projectId: PROJECT_ID }),
  searchParams: Promise.resolve({ p: "main.tex" }),
});

beforeEach(() => {
  vi.clearAllMocks();
  state.principal = { kind: "guest", id: "guest-abc", projectId: PROJECT_ID, displayName: "Guest ABCD", colour: "#e0567b" };
  state.denied = false;
  state.needed = [];
  state.redirects = [];
  state.keyStatusCalls = [];
  state.dbSelectCalls = 0;
});

describe("EditorPage", () => {
  it("guest loads /u/:id and sees the editor with full document content", async () => {
    const markup = renderToStaticMarkup(await page());
    expect(markup).toContain('data-testid="editor-client"');
    expect(markup).toContain('data-user="Guest ABCD"');
    expect(markup).toContain('data-email=""');
    expect(markup).toContain('data-content="hello"');
    expect(markup).toContain('data-ai="false"');
    expect(state.needed).toEqual(["viewer"]);
    expect(listDocumentRecords).toHaveBeenCalledWith(PROJECT_ID);
    expect(state.keyStatusCalls).toEqual([]);
    expect(state.dbSelectCalls).toBe(0);
  });

  it("registered users keep the BYOK key status and profile lookup", async () => {
    state.principal = { kind: "user", id: "u1", role: "owner" };
    const markup = renderToStaticMarkup(await page());
    expect(markup).toContain('data-user="Ada Lovelace"');
    expect(state.keyStatusCalls).toEqual(["u1"]);
    expect(state.dbSelectCalls).toBe(1);
  });

  it("banned link cookie is denied on the editor page", async () => {
    state.principal = null; // resolvePrincipal returns null for a banned cookie
    await expect(page()).rejects.toThrow("REDIRECT:/login");
    expect(state.redirects).toEqual(["/login"]);
    expect(listDocumentRecords).not.toHaveBeenCalled();
  });

  it("forbidden principal does not see the editor", async () => {
    state.denied = true;
    await expect(page()).rejects.toThrow("NOT_FOUND");
  });
});
