// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const PROJECT_ID = "00000000-0000-4000-8000-000000000000";
const RANK: Record<string, number> = { owner: 3, editor: 2, viewer: 1 };
const state = vi.hoisted(() => ({
  principal: null as null | Record<string, unknown>,
  role: "editor" as string,
  claims: null as null | { projectId: string; tokenHash: string; userId?: string; exp: number },
  projectClaims: [] as Array<unknown>,
  needed: [] as string[],
  redirects: [] as string[],
  keyStatusCalls: [] as string[],
  dbSelectCalls: 0,
  generalAccess: "link" as "link" | "invited",
  canShare: false,
  memberRows: [] as Array<{ userId: string }>,
  teamContributors: 2,
  canPostTeamChat: false,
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
    linkClaimsFromHeaders: () => state.claims,
    requireProjectAccess: async (principal: unknown, _id: string, needed: string) => {
      state.needed.push(needed);
      if (!principal) throw new UnauthorizedError();
      if ((RANK[state.role] ?? 0) < (RANK[needed] ?? 0)) throw new ForbiddenError("project_access");
      return { principal, project: { id: PROJECT_ID, ownerId: "owner-1" }, role: state.role };
    },
    requireProjectSharingAccess: async () => {
      if (!state.canPostTeamChat) throw new ForbiddenError("sharing");
      return {
        principal: { kind: "user", id: "member-1", role: "member" },
        project: { id: PROJECT_ID, ownerId: "owner-1" },
        role: "member",
      };
    },
    isGuestPrincipal: (principal: { kind: string }) => principal.kind === "guest",
  };
});

vi.mock("@/lib/projects", () => ({
  getProjectAccessible: vi.fn(async (_principal: unknown, _projectId: string, claims: unknown) => {
    state.projectClaims.push(claims);
    return {
      id: PROJECT_ID, name: "Shared Project", mainDocumentId: "doc-1", generalAccess: state.generalAccess,
      canShare: state.canShare,
    };
  }),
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
vi.mock("@/lib/team-chat", () => ({
  countContributors: vi.fn(async () => state.teamContributors),
}));
vi.mock("@/auth/llm-key", () => ({ getLlmKeyStatus: vi.fn(async (id: string) => { state.keyStatusCalls.push(id); return { configured: false }; }) }));
vi.mock("@spektrum/shared/env", async (io) => ({
  ...(await io<typeof import("@spektrum/shared/env")>()),
  loadWebEnv: () => ({ llmApiKey: "" }),
}));
vi.mock("@spektrum/db", async () => {
  const { projectMembers } = await import("@spektrum/db/schema");
  return {
    db: {
      select: () => {
        state.dbSelectCalls += 1;
        return {
          from: (table: unknown) => ({
            where: () => ({
              limit: async () =>
                table === projectMembers
                  ? state.memberRows
                  : [{ name: "Ada Lovelace" }],
            }),
          }),
        };
      },
    },
  };
});

vi.mock("./editor-client", () => ({
  EditorClient: (props: {
    user: { name: string; email?: string };
    documents: Array<{ content: string | null }>;
    aiEnabled: boolean;
    role: string;
    readOnly: boolean;
    collabEnabled: boolean;
    canInvite: boolean;
    teamChatEnabled: boolean;
    canPostTeamChat: boolean;
  }) => (
    <div
      data-testid="editor-client"
      data-user={props.user.name}
      data-email={props.user.email ?? ""}
      data-documents={props.documents.length}
      data-content={props.documents[0]?.content ?? ""}
      data-ai={String(props.aiEnabled)}
      data-role={props.role}
      data-read-only={String(props.readOnly)}
      data-collab={String(props.collabEnabled)}
      data-can-invite={String(props.canInvite)}
      data-team-enabled={String(props.teamChatEnabled)}
      data-can-post-team={String(props.canPostTeamChat)}
    />
  ),
}));

import EditorPage from "./page";
import { listDocumentRecords } from "@/lib/documents";
import { getProjectAccessible } from "@/lib/projects";

const page = () => EditorPage({
  params: Promise.resolve({ projectId: PROJECT_ID }),
  searchParams: Promise.resolve({ p: "main.tex" }),
});

beforeEach(() => {
  vi.clearAllMocks();
  state.principal = { kind: "guest", id: "guest-abc", projectId: PROJECT_ID, displayName: "Guest ABCD", colour: "#e0567b" };
  state.role = "editor";
  state.claims = { projectId: PROJECT_ID, tokenHash: "hash", exp: Math.floor(Date.now() / 1000) + 3600 };
  state.projectClaims = [];
  state.needed = [];
  state.redirects = [];
  state.keyStatusCalls = [];
  state.dbSelectCalls = 0;
  state.generalAccess = "link";
  state.canShare = false;
  state.memberRows = [];
  state.teamContributors = 2;
  state.canPostTeamChat = false;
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
    expect(getProjectAccessible).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, state.claims);
    expect(listDocumentRecords).toHaveBeenCalledWith(PROJECT_ID);
    expect(state.keyStatusCalls).toEqual([]);
    expect(state.dbSelectCalls).toBe(0);
  });

  it("a registered non-member opens /u/:id via a link cookie and sees the editor", async () => {
    state.principal = { kind: "user", id: "visitor-1", role: "editor" };
    state.claims = { projectId: PROJECT_ID, tokenHash: "hash", userId: "visitor-1", exp: Math.floor(Date.now() / 1000) + 3600 };
    const markup = renderToStaticMarkup(await page());
    expect(markup).toContain('data-testid="editor-client"');
    expect(markup).toContain('data-user="Ada Lovelace"');
    expect(getProjectAccessible).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, state.claims);
  });

  it("only project owners and members get the Invite control", async () => {
    state.principal = { kind: "user", id: "visitor-1", role: "editor" };
    state.claims = { projectId: PROJECT_ID, tokenHash: "hash", userId: "visitor-1", exp: Math.floor(Date.now() / 1000) + 3600 };
    expect(renderToStaticMarkup(await page())).toContain('data-can-invite="false"');

    state.principal = { kind: "user", id: "member-1", role: "viewer" };
    state.canShare = true;
    expect(renderToStaticMarkup(await page())).toContain('data-can-invite="true"');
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
    state.role = "none";
    await expect(page()).rejects.toThrow("NOT_FOUND");
  });

  it("RSC passes role and readOnly from the resolved principal", async () => {
    state.principal = { kind: "user", id: "u1", role: "member" };
    state.role = "owner";
    let markup = renderToStaticMarkup(await page());
    expect(markup).toContain('data-role="owner"');
    expect(markup).toContain('data-read-only="false"');

    // A member whose project role is viewer is read-only in the editor.
    state.principal = { kind: "user", id: "u2", role: "member" };
    state.role = "viewer";
    markup = renderToStaticMarkup(await page());
    expect(markup).toContain('data-role="viewer"');
    expect(markup).toContain('data-read-only="true"');
  });

  it("RSC passes collabEnabled true in link mode without a member row", async () => {
    const markup = renderToStaticMarkup(await page());
    expect(markup).toContain('data-collab="true"');
    // Link mode short-circuits the project_members lookup; a guest also has no
    // users-by-id profile lookup to make.
    expect(state.dbSelectCalls).toBe(0);
  });

  it("RSC passes collabEnabled true when a member row exists in invited mode", async () => {
    state.generalAccess = "invited";
    state.memberRows = [{ userId: "u2" }];
    state.principal = { kind: "user", id: "u1", role: "owner" };
    const markup = renderToStaticMarkup(await page());
    expect(markup).toContain('data-collab="true"');
  });

  it("RSC passes collabEnabled false in invited mode with no member rows", async () => {
    state.generalAccess = "invited";
    state.memberRows = [];
    state.principal = { kind: "user", id: "u1", role: "owner" };
    const markup = renderToStaticMarkup(await page());
    expect(markup).toContain('data-collab="false"');
  });

  it("RSC gates team chat on member count and registered membership", async () => {
    state.teamContributors = 1;
    expect(renderToStaticMarkup(await page())).toContain('data-team-enabled="false"');

    state.teamContributors = 2;
    expect(renderToStaticMarkup(await page())).toContain('data-team-enabled="true"');
    expect(renderToStaticMarkup(await page())).toContain('data-can-post-team="false"');

    state.canPostTeamChat = true;
    expect(renderToStaticMarkup(await page())).toContain('data-can-post-team="true"');
  });
});
