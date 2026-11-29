// Curated LaTeX commands plus labels/macros parsed from the open project's
// documents (design §Decision 3). One provider per Monaco instance, registered
// by `registerLanguages`; the document source is read on every request so a
// project switch never leaks another project's labels into the suggestions.

import type * as monaco from "monaco-editor";

export interface CompletionDocument {
  path: string;
  content: string | null;
}

export type ProjectDocumentsSource = () => readonly CompletionDocument[];

const documentsByProject = new Map<string, readonly CompletionDocument[]>();
let activeProjectId: string | null = null;

/** The editor shell publishes each project's documents here. Keeping them in
 *  per-project slots means a late effect from an unmounted island cannot
 *  replace another project's suggestions. */
export function setLatexCompletionDocuments(
  projectId: string,
  documents: readonly CompletionDocument[],
): void {
  documentsByProject.set(projectId, documents);
}

/** Only the currently open project's documents feed completions. */
export function setActiveLatexCompletionProject(projectId: string): void {
  activeProjectId = projectId;
}

export function getProjectDocuments(): readonly CompletionDocument[] {
  return activeProjectId === null
    ? []
    : (documentsByProject.get(activeProjectId) ?? []);
}

export interface LatexCompletionsRegistration {
  dispose(): void;
}

interface CuratedCommand {
  label: string;
  insertText: string;
  detail: string;
}

// `${TM_SELECTED_TEXT}` is Monaco's snippet variable for the current
// selection — a single completion wraps what the user had highlighted.
const CURATED_COMMANDS: readonly CuratedCommand[] = [
  { label: "\\documentclass", insertText: "\\documentclass{${1:article}}$0", detail: "document class" },
  { label: "\\usepackage", insertText: "\\usepackage{${1:package}}$0", detail: "package" },
  { label: "\\section", insertText: "\\section{${1:title}}$0", detail: "section heading" },
  { label: "\\subsection", insertText: "\\subsection{${1:title}}$0", detail: "subsection heading" },
  { label: "\\textbf", insertText: "\\textbf{${TM_SELECTED_TEXT}}$0", detail: "bold text" },
  { label: "\\emph", insertText: "\\emph{${TM_SELECTED_TEXT}}$0", detail: "emphasised text" },
  { label: "\\frac", insertText: "\\frac{${1:numerator}}{${2:denominator}}$0", detail: "fraction" },
  { label: "\\sqrt", insertText: "\\sqrt{${1:radicand}}$0", detail: "square root" },
  { label: "\\sum", insertText: "\\sum_{${1:i}=${2:1}}^{${3:n}} $0", detail: "summation" },
  { label: "\\int", insertText: "\\int_{${1:0}}^{${2:1}} $0", detail: "integral" },
  { label: "\\[", insertText: "\\[\n\t$0\n\\]", detail: "display math" },
  { label: "\\begin{equation}", insertText: "\\begin{equation}\n\t$0\n\\end{equation}", detail: "equation environment" },
  { label: "\\label", insertText: "\\label{${1:key}}$0", detail: "cross-reference label" },
  { label: "\\ref", insertText: "\\ref{${1:key}}$0", detail: "cross-reference" },
  { label: "\\cite", insertText: "\\cite{${1:key}}$0", detail: "citation" },
];

interface ParsedMacro {
  name: string;
  args: number;
  path: string;
}

function parseProject(documents: readonly CompletionDocument[]): {
  labels: Map<string, string>;
  macros: Map<string, ParsedMacro>;
} {
  const labels = new Map<string, string>();
  const macros = new Map<string, ParsedMacro>();

  for (const doc of documents) {
    const content = doc.content ?? "";
    for (const match of content.matchAll(/\\label\s*\{([^{}]+)\}/g)) {
      const name = match[1]?.trim();
      if (name && !labels.has(name)) labels.set(name, doc.path);
    }
    // \newcommand{\foo}[1]{...} and the shorter \newcommand\foo[1]{...}.
    const declared = /\\(?:new|renew|provide)command\s*\{\s*\\([A-Za-z@]+)\s*\}(?:\s*\[(\d+)\])?/g;
    const bare = /\\(?:new|renew|provide)command\s*\\([A-Za-z@]+)(?:\s*\[(\d+)\])?/g;
    for (const pattern of [declared, bare]) {
      for (const match of content.matchAll(pattern)) {
        const name = match[1];
        if (!name || macros.has(name)) continue;
        macros.set(name, {
          name,
          args: Number(match[2] ?? 0),
          path: doc.path,
        });
      }
    }
    // \def\foo#1#2{...}
    for (const match of content.matchAll(/\\def\s*\\([A-Za-z@]+)((?:#\d)*)/g)) {
      const name = match[1];
      if (!name || macros.has(name)) continue;
      macros.set(name, {
        name,
        args: (match[2]?.match(/#\d/g) ?? []).length,
        path: doc.path,
      });
    }
  }
  return { labels, macros };
}

function macroSnippet(macro: ParsedMacro): string {
  if (macro.args === 0) return `\\${macro.name}$0`;
  const placeholders = Array.from(
    { length: macro.args },
    (_, index) => "${" + (index + 1) + ":arg" + (index + 1) + "}",
  );
  return `\\${macro.name}{${placeholders.join("}{")}}$0`;
}

const registrations = new WeakMap<object, LatexCompletionsRegistration>();

export function registerLatexCompletions(
  m: typeof monaco,
  getProjectDocuments: ProjectDocumentsSource,
): LatexCompletionsRegistration {
  const key = m as object;
  const existing = registrations.get(key);
  if (existing) return existing;

  const snippetRule =
    m.languages.CompletionItemInsertTextRule?.InsertAsSnippet ?? 4;
  const kinds = m.languages.CompletionItemKind;

  const registered = m.languages.registerCompletionItemProvider("latex", {
    triggerCharacters: ["\\", "{"],
    provideCompletionItems: (model, position) => {
      const word = model.getWordUntilPosition(position);
      // Monaco's word pattern excludes "\": after typing "\sec" the word is
      // "sec" and starts at column 2. Extend the replacement range over the
      // backslash so every insertText (which begins with "\") is not doubled.
      const line = model.getLineContent(position.lineNumber) ?? "";
      const startColumn =
        word.startColumn > 1 && line[word.startColumn - 2] === "\\"
          ? word.startColumn - 1
          : word.startColumn;
      const range = {
        startLineNumber: position.lineNumber,
        startColumn,
        endLineNumber: position.lineNumber,
        endColumn: position.column,
      };
      const snippet = (item: CuratedCommand): monaco.languages.CompletionItem => ({
        label: item.label,
        kind: kinds?.Snippet ?? 15,
        detail: item.detail,
        insertText: item.insertText,
        insertTextRules: snippetRule,
        range,
      });
      const suggestions: monaco.languages.CompletionItem[] =
        CURATED_COMMANDS.map(snippet);

      const { labels, macros } = parseProject(getProjectDocuments());
      for (const [name, path] of labels) {
        suggestions.push({
          label: `\\ref{${name}}`,
          kind: kinds?.Reference ?? 21,
          detail: `label · ${path}`,
          insertText: `\\ref{${name}}`,
          range,
        });
      }
      for (const macro of macros.values()) {
        suggestions.push({
          label: `\\${macro.name}`,
          kind: kinds?.Variable ?? 4,
          detail: `macro · ${macro.path}`,
          insertText: macroSnippet(macro),
          insertTextRules: snippetRule,
          range,
        });
      }
      return { suggestions };
    },
  });

  const registration: LatexCompletionsRegistration = {
    dispose() {
      registrations.delete(key);
      registered.dispose();
    },
  };
  registrations.set(key, registration);
  return registration;
}
