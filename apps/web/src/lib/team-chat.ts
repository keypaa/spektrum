// Contributor chat store — design decision 6. Project messages are distinct
// from AI threads: they are owned by a project, attributed to a registered
// user, and paginated by creation time. Only the route (which verifies
// membership) may call these helpers.
import { and, count, desc, eq, lt } from "drizzle-orm";
import { db } from "@spektrum/db";
import { projectMembers, projectMessages, users } from "@spektrum/db/schema";

export interface TeamMessage {
  id: string;
  projectId: string;
  userId: string;
  body: string;
  createdAt: string;
  authorName: string;
  authorColour: string;
}

export const TEAM_CHAT_DEFAULT_LIMIT = 50;
export const TEAM_CHAT_MAX_LIMIT = 100;

// Stable, user-controlled-CSS-free palette for message author chips.
const AUTHOR_COLOURS = [
  "#e0567b",
  "#3b82f6",
  "#f59e0b",
  "#10b981",
  "#8b5cf6",
  "#06b6d4",
] as const;

export function authorColour(userId: string): string {
  let hash = 0;
  for (const char of userId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AUTHOR_COLOURS[hash % AUTHOR_COLOURS.length]!;
}

function displayName(name: string | null, email: string | null, userId: string): string {
  return name?.trim() || email?.trim() || userId;
}

/** Owner plus registered member rows. Link holders are not contributors. */
export async function countContributors(projectId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(projectMembers)
    .where(eq(projectMembers.projectId, projectId));
  return (row?.value ?? 0) + 1;
}

export async function createMessage(input: {
  projectId: string;
  userId: string;
  body: string;
}): Promise<TeamMessage> {
  const [row] = await db.insert(projectMessages).values(input).returning();
  const [author] = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, input.userId))
    .limit(1);
  return {
    id: row!.id,
    projectId: row!.projectId,
    userId: row!.userId,
    body: row!.body,
    createdAt: row!.createdAt.toISOString(),
    authorName: displayName(author?.name ?? null, author?.email ?? null, input.userId),
    authorColour: authorColour(input.userId),
  };
}

/** Newest page first on the wire, reversed to chronological order for display. */
export async function listMessages(input: {
  projectId: string;
  before?: string | undefined;
  limit?: number | undefined;
}): Promise<TeamMessage[]> {
  const limit = Math.min(
    TEAM_CHAT_MAX_LIMIT,
    Math.max(1, input.limit ?? TEAM_CHAT_DEFAULT_LIMIT),
  );
  const before = input.before ? new Date(input.before) : null;
  const rows = await db
    .select({
      id: projectMessages.id,
      projectId: projectMessages.projectId,
      userId: projectMessages.userId,
      body: projectMessages.body,
      createdAt: projectMessages.createdAt,
      name: users.name,
      email: users.email,
    })
    .from(projectMessages)
    .innerJoin(users, eq(users.id, projectMessages.userId))
    .where(
      before
        ? and(
            eq(projectMessages.projectId, input.projectId),
            lt(projectMessages.createdAt, before),
          )
        : eq(projectMessages.projectId, input.projectId),
    )
    .orderBy(desc(projectMessages.createdAt))
    .limit(limit);
  return rows.reverse().map((row) => ({
    id: row.id,
    projectId: row.projectId,
    userId: row.userId,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    authorName: displayName(row.name, row.email, row.userId),
    authorColour: authorColour(row.userId),
  }));
}
