// The wire contract shared by the realtime server and the client hook. Kept in
// its own dependency-free module so a browser bundle never pulls in the DB
// layer that `yjs-store.ts` needs.

/** The single Y.Text every room binds (mirrored by `yjs-store.ts`). */
export const ROOM_TEXT_KEY = "content";

/** `?room=<projectId>:<documentId>` as required by the realtime route. */
export function collabRoomName(projectId: string, documentId: string): string {
  return `${projectId}:${documentId}`;
}
