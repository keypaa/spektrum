import { syncTexMapSchema, type SyncTexMap } from "@spektrum/shared/compile";

/**
 * Fetch the compact SyncTeX map for a committed render (null when absent).
 * The server checks ownership and streams the render's map; an unexpected
 * payload is treated as absent rather than trusted.
 */
export async function fetchSyncTex(
  projectId: string,
  revision: string,
): Promise<SyncTexMap | null> {
  try {
    const res = await fetch(
      `/api/projects/${projectId}/render/${revision}/synctex`,
      { cache: "no-store" },
    );
    if (!res.ok) return null;
    const parsed = syncTexMapSchema.safeParse(await res.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
