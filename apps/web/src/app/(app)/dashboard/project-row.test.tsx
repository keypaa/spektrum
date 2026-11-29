// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { ProjectRow } from "./project-row";
import type { ProjectRow as ProjectRowModel } from "@/lib/projects";

afterEach(cleanup);

const project = (shared?: boolean): ProjectRowModel => {
  const base: ProjectRowModel = {
    id: "p1", name: "Team Project", folderId: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
  };
  return shared === undefined ? base : { ...base, shared };
};

describe("ProjectRow", () => {
  it("renders a Shared badge for a shared project", () => {
    render(<ProjectRow project={project(true)} now={new Date()} index={0} onRename={vi.fn()} />);
    expect(screen.getByText("Shared")).toBeTruthy();
    expect(screen.getByText("Team Project")).toBeTruthy();
  });

  it("omits the badge for an owned project", () => {
    render(<ProjectRow project={project()} now={new Date()} index={0} onRename={vi.fn()} />);
    expect(screen.queryByText("Shared")).toBeNull();
  });
});
