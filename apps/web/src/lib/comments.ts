import { desc, eq } from "drizzle-orm";
import { db } from "@spektrum/db";
import { projectComments } from "@spektrum/db/schema";

export interface CommentRow {
  id: string;
  projectId: string;
  userId: string;
  path: string;
  startLine: number;
  endLine: number;
  quote: string;
  body: string;
  resolvedAt: Date | null;
  createdAt: Date;
}

export interface NewComment {
  projectId: string;
  userId: string;
  path: string;
  startLine: number;
  endLine: number;
  quote: string;
  body: string;
}

export async function createComment(input: NewComment): Promise<CommentRow> {
  const [row] = await db
    .insert(projectComments)
    .values(input)
    .returning();
  return row!;
}

export async function listComments(input: {
  projectId: string;
}): Promise<CommentRow[]> {
  return db
    .select()
    .from(projectComments)
    .where(eq(projectComments.projectId, input.projectId))
    .orderBy(desc(projectComments.createdAt));
}
