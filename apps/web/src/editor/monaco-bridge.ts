// The active Monaco editor/model, published by the editor island and consumed
// by useCollabDocument. The hook's public interface takes only ids and flags,
// so this registry is how it finds the model to bind without threading Monaco
// objects through React state.

import type { editor } from "monaco-editor";

export interface MonacoBindingTarget {
  editor: editor.IStandaloneCodeEditor;
  model: editor.ITextModel;
}

let current: MonacoBindingTarget | null = null;
const listeners = new Set<() => void>();

/** Publish a new binding target (or `null` when the editor unmounts). */
export function setMonacoBindingTarget(next: MonacoBindingTarget | null): void {
  if (current?.editor === next?.editor && current?.model === next?.model) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

export function getMonacoBindingTarget(): MonacoBindingTarget | null {
  return current;
}

/** Subscribe to target changes; returns an unsubscribe function. */
export function subscribeMonacoBindingTarget(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
