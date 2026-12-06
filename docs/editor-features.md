# Editor features: inline AI, LaTeX completions and formula preview

## Inline AI (Ctrl+K)

Ctrl+K (Cmd+K on macOS) opens a small menu anchored at the cursor instead of
starting a new chat. The conversation and any in-flight stream are left alone;
prompts from the menu join the current thread.

| Action | What it does |
|---|---|
| **Proofread** | Sends the selected text with a proofreading prompt. The model lists corrections; it does not edit the file itself. |
| **Comment** | Creates a project comment anchored to the selected lines (the quote is the selection, the opening body is "Please review this selection.") and opens the **Comments** panel. |
| **Move to file** | Opens the move dialog and moves the selected lines into another project file. An existing path is rejected, so a move never overwrites a file. |
| **Edit with AI** | Sends the selection with an editing prompt; proposed changes arrive as a diff card you accept or reject. |

The four actions need a non-empty selection. The prompt row is independent:
type a request and press Enter (Shift+Enter inserts a newline). With a selection
the prompt is scoped to it; with a collapsed caret it pins the active file.
Escape closes the menu, and pressing Ctrl+K again focuses and selects the
prompt.

## LaTeX completions

Typing `\` or `{` in a .tex file opens completions:

- curated commands and environments (`\documentclass`, `\usepackage`,
  `\section`, `\frac`, `\begin{equation}`, ...) inserted as snippets with
  tab stops; a snippet that wraps text (`\textbf`, `\emph`) uses the current
  selection;
- `\ref{...}` suggestions for every `\label{...}` in the open project;
- project macros declared with `\newcommand`, `\renewcommand`,
  `\providecommand` or `\def`, with one placeholder per declared argument.

Only the active project's documents feed suggestions: a project switch cannot
leak another project's labels or macros.

## Formula preview

While the caret sits inside a math span, a floating KaTeX card renders it:

- `$...$` inline math;
- `$$...$$` and `\[...\]` display math.

Escaped dollars (`\$5`) are not delimiters, and inline math does not span a
newline. Press the close button to dismiss the card until the caret moves
again. A malformed formula shows its raw source in red instead of breaking the
editor.
