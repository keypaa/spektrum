/**
 * Whether the AI composer may be shown for this principal on this project.
 *
 * The chat and thread routes are owner-scoped, so a non-owner member would get
 * a 404 from the first send. Keep the composer off for them instead of
 * offering a control that cannot work; the project owner keeps the existing
 * per-user key / deployment key behaviour.
 */
export function aiComposerEnabled(input: {
  isProjectOwner: boolean;
  keyConfigured: boolean;
  isGlobalOwner: boolean;
  deploymentKey: boolean;
}): boolean {
  if (!input.isProjectOwner) return false;
  return (
    input.keyConfigured || (input.isGlobalOwner && input.deploymentKey)
  );
}
