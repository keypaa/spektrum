// @spektrum/db — collaboration, sharing and feedback tables.
// Kept in its own unit; schema.ts re-exports it so drizzle-kit and the Drizzle
// client see these tables alongside the core schema.
// Design: zenno/specs/2026-11-28-collaboration-sharing-design.md
import {
  bigint,
  bigserial,
  customType,
  index,
  inet,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { citext } from "./citext";
import { documents, projects, users } from "./schema";

// Drizzle 0.45 has no built-in bytea column; this mirrors the citext helper.
// Yjs state and updates are raw bytes in the database, Uint8Array in TS.
export const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType() {
    return "bytea";
  },
  toDriver(value: Uint8Array) {
    return value;
  },
  fromDriver(value: Uint8Array) {
    return new Uint8Array(value);
  },
});

export const inviteRoleEnum = pgEnum("invite_role", ["editor", "viewer"]);
export const feedbackRatingEnum = pgEnum("feedback_rating", [
  "helpful",
  "needs_work",
]);

// Email invitations to a project. Uniqueness is on the redemption token, not
// on the invited email or the accepting user: one person may accept invites
// to several projects (design §Data model changes).
export const projectInvites = pgTable(
  "project_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    email: citext("email").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    role: inviteRoleEnum("role").notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedUserId: text("accepted_user_id")
      .references(() => users.id, { onDelete: "cascade" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("project_invites_accepted_user_idx").on(table.acceptedUserId)],
);

// Append-only log of Yjs updates. bigserial + (projectId, documentId, id)
// index supports replay in id order and compaction up to an id watermark.
export const yjsUpdates = pgTable(
  "yjs_updates",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    update: bytea("update").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("yjs_updates_project_document_id_idx").on(
      table.projectId,
      table.documentId,
      table.id,
    ),
  ],
);

// One compacted state per room. The row is also the room marker: its presence
// is what makes the legacy PATCH path reject a document (design §Data model).
export const yjsSnapshots = pgTable(
  "yjs_snapshots",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    state: bytea("state").notNull(),
    updatesThrough: bigint("updates_through", { mode: "number" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.documentId] })],
);

// Simple project-level comments anchored to a selected LaTeX line range.
// These are notes, not review threads (design §Non-goals); `resolvedAt` is the
// only lifecycle state. Comment authors are registered users — link guests
// cannot be attributed to a users row, and anonymous commenting is a non-goal.
export const projectComments = pgTable(
  "project_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    startLine: integer("start_line").notNull(),
    endLine: integer("end_line").notNull(),
    quote: text("quote").notNull(),
    body: text("body").notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("project_comments_project_created_idx").on(
      table.projectId,
      table.createdAt,
    ),
  ],
);

// Project-scoped contributor chat (design decision 6). This is deliberately
// separate from AI threads: only the owner and registered project members may
// post, and link guests are denied by the API. Author identity is a users row,
// never a guest fingerprint.
export const projectMessages = pgTable(
  "project_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("project_messages_project_created_idx").on(
      table.projectId,
      table.createdAt,
    ),
  ],
);

export const feedback = pgTable("feedback", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  rating: feedbackRatingEnum("rating").notNull(),
  comment: text("comment"),
  ip: inet("ip"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});
