/**
 * Token from a relative `/join/<token>` path.
 *
 * Join links and the login page's `from` parameter both use this shape. Only
 * relative paths are accepted: an absolute URL must never turn into an invite
 * context (or a post-login redirect) for another origin.
 */
export function joinTokenFromPath(value: string | null | undefined): string | null {
  if (!value || !value.startsWith("/join/")) return null;
  const token = value.slice("/join/".length).split(/[/?#]/)[0];
  if (!token) return null;
  try {
    return decodeURIComponent(token);
  } catch {
    return null;
  }
}
