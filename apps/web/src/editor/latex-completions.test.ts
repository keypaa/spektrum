import { describe, expect, it, vi } from "vitest";
import {
  getProjectDocuments,
  registerLatexCompletions,
  setActiveLatexCompletionProject,
  setLatexCompletionDocuments,
  type CompletionDocument,
} from "./latex-completions";

/** What the provider hands back to Monaco — only the fields we rely on. */
type Completion = {
  label: string;
  insertText: string;
  insertTextRules?: number;
  kind?: number;
  detail?: string;
  range?: {
    startLineNumber: number;
    startColumn: number;
    endLineNumber: number;
    endColumn: number;
  };
};
type Provider = {
  provideCompletionItems: (
    model: unknown,
    position: unknown,
    context: unknown,
    token: unknown,
  ) => { suggestions: Completion[] };
};

function fakeMonaco() {
  let provider: Provider | null = null;
  const registration = vi.fn(() => ({ dispose: vi.fn() }));
  const languages = {
    registerCompletionItemProvider: vi.fn((_selector: string, p: Provider) => {
      provider = p;
      return registration();
    }),
    CompletionItemKind: { Snippet: 15, Reference: 21, Variable: 4 },
    CompletionItemInsertTextRule: { None: 0, InsertAsSnippet: 4 },
  };
  return {
    m: {
      languages,
    } as unknown as Parameters<typeof registerLatexCompletions>[0],
    register: languages.registerCompletionItemProvider,
    registration,
    provider: (): Provider => {
      if (!provider) throw new Error("no completion provider was registered");
      return provider;
    },
  };
}

const MODEL = {
  getWordUntilPosition: () => ({ word: "", startColumn: 1, endColumn: 3 }),
  getLineContent: () => "",
};
const POSITION = { lineNumber: 1, column: 3 };

function current(fake: ReturnType<typeof fakeMonaco>): Completion[] {
  return fake
    .provider()
    .provideCompletionItems(MODEL, POSITION, {}, {}).suggestions;
}

const labels = (items: Completion[]): string[] => items.map((item) => item.label);

describe("registerLatexCompletions", () => {
  it("curated commands present", () => {
    const fake = fakeMonaco();
    registerLatexCompletions(fake.m, () => []);
    const items = current(fake);
    const byLabel = new Map(items.map((item) => [item.label, item]));

    expect(byLabel.has("\\section")).toBe(true);
    expect(byLabel.has("\\frac")).toBe(true);
    expect(byLabel.get("\\section")?.insertText).toContain("${1:");
    // A snippet item must carry the snippet rule, with TM_SELECTED_TEXT
    // standing for whatever the user had selected before invoking completion.
    const surround = byLabel.get("\\textbf");
    expect(surround?.insertText).toContain("TM_SELECTED_TEXT");
    expect(surround?.insertTextRules).toBe(4);
  });

  it("project labels/macros included", () => {
    const fake = fakeMonaco();
    const documents: CompletionDocument[] = [
      {
        path: "main.tex",
        content: "\\documentclass{article}\n\\label{sec:intro}\n\\newcommand{\\foo}[1]{#1}",
      },
      {
        path: "chapters/plot.tex",
        content: "\\label{fig:plot}\n\\def\\bar{x}",
      },
    ];
    registerLatexCompletions(fake.m, () => documents);
    const found = labels(current(fake));

    expect(found).toContain("\\ref{sec:intro}");
    expect(found).toContain("\\ref{fig:plot}");
    expect(found).toContain("\\foo");
    expect(found).toContain("\\bar");
    // Curated commands remain available alongside the project-derived items.
    expect(found).toContain("\\section");
  });

  it("provider registered once", () => {
    const fake = fakeMonaco();
    registerLatexCompletions(fake.m, () => []);
    registerLatexCompletions(fake.m, () => []);

    expect(fake.register).toHaveBeenCalledTimes(1);
    expect(fake.register).toHaveBeenCalledWith(
      "latex",
      expect.objectContaining({
        provideCompletionItems: expect.any(Function),
      }),
    );
  });

  it("does not leak labels between projects", () => {
    const fake = fakeMonaco();
    let documents: readonly CompletionDocument[] = [
      { path: "main.tex", content: "\\label{only-a}" },
    ];
    const registration = registerLatexCompletions(fake.m, () => documents);
    expect(labels(current(fake))).toContain("\\ref{only-a}");

    // The shell swaps the source when the open project changes; the provider
    // reads it on every request, so nothing from the previous project survives.
    documents = [{ path: "main.tex", content: "\\label{only-b}" }];
    const after = labels(current(fake));
    expect(after).not.toContain("\\ref{only-a}");
    expect(after).toContain("\\ref{only-b}");

    registration.dispose();
    expect(fake.registration.mock.results[0]?.value.dispose).toHaveBeenCalledTimes(1);
    // Once disposed, a fresh registration is allowed (e.g. after an editor
    // teardown) and never reuses the old project's documents.
    registerLatexCompletions(fake.m, () => documents);
    expect(fake.register).toHaveBeenCalledTimes(2);
  });

  it("replaces the whole command including its leading backslash", () => {
    const fake = fakeMonaco();
    registerLatexCompletions(fake.m, () => []);
    // Monaco's word pattern excludes "\", so after typing "\sec" the word is
    // "sec" and starts at column 2 of the line "\sec".
    const line = "\\sec";
    const model = {
      getWordUntilPosition: () => ({ word: "sec", startColumn: 2, endColumn: 5 }),
      getLineContent: () => line,
    };
    const items = fake
      .provider()
      .provideCompletionItems(
        model,
        { lineNumber: 1, column: 5 },
        {},
        {},
      ).suggestions;
    const section = items.find((item) => item.label === "\\section");
    expect(section?.range).toEqual({
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 5,
    });
    const inserted = section!.insertText
      .replace(/\$\{(\d+):([^}]*)\}/g, "$2")
      .replace(/\$0/g, "");
    expect(line.slice(0, 0) + inserted + line.slice(4)).toBe("\\section{title}");
  });

  it("scopes documents by project id", () => {
    const p1: readonly CompletionDocument[] = [
      { path: "main.tex", content: "\\label{only-p1}" },
    ];
    const p2: readonly CompletionDocument[] = [
      { path: "main.tex", content: "\\label{only-p2}" },
    ];
    setActiveLatexCompletionProject("p1");
    setLatexCompletionDocuments("p1", p1);
    expect(getProjectDocuments()).toEqual(p1);

    setActiveLatexCompletionProject("p2");
    setLatexCompletionDocuments("p2", p2);
    expect(getProjectDocuments()).toEqual(p2);

    // A late p1 effect cannot overwrite the active p2 source.
    setLatexCompletionDocuments("p1", p1);
    expect(getProjectDocuments()).toEqual(p2);
  });
});
