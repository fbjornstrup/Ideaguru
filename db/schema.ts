import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";

export const EMBEDDING_DIMENSIONS = 1536;

export const ENTRY_TYPES = [
  "idea",
  "meeting",
  "task",
  "book",
  "business",
  "personal",
  "note",
] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];

export type RecordingStatus =
  | "receiving" // segments are still arriving
  | "ended" // the client said it is done; waiting for processing
  | "ready" // transcribed and understood
  | "failed";

export type SegmentStatus = "uploaded" | "transcribing" | "transcribed" | "failed";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const profiles = pgTable("profiles", {
  userId: text("user_id").primaryKey(),
  timezone: text("timezone").notNull().default("UTC"),
  /** Overrides the default monthly allowance for this user, in seconds. */
  monthlySecondsLimit: integer("monthly_seconds_limit"),
  createdAt: createdAt(),
});

export const recordings = pgTable(
  "recordings",
  {
    id: uuid("id").primaryKey(),
    userId: text("user_id").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    durationMs: integer("duration_ms").notNull().default(0),
    timezone: text("timezone").notNull().default("UTC"),
    status: text("status").$type<RecordingStatus>().notNull().default("receiving"),
    expectedSegments: integer("expected_segments"),
    transcript: text("transcript"),
    language: text("language"),
    error: text("error"),
    /** How many times the final "understand" step has been tried. */
    attempts: integer("attempts").notNull().default(0),
    /** Set while one request is finalising this recording, so two cannot overlap. */
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("recordings_user_status_idx").on(t.userId, t.status)],
);

export const segments = pgTable(
  "segments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    recordingId: uuid("recording_id")
      .notNull()
      .references(() => recordings.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    idx: integer("idx").notNull(),
    storagePath: text("storage_path").notNull(),
    mime: text("mime").notNull(),
    bytes: integer("bytes").notNull(),
    durationMs: integer("duration_ms").notNull().default(0),
    status: text("status").$type<SegmentStatus>().notNull().default("uploaded"),
    transcript: text("transcript"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("segments_recording_idx").on(t.recordingId, t.idx)],
);

export const folders = pgTable(
  "folders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    parentId: uuid("parent_id"),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    createdBy: text("created_by").$type<"system" | "ai" | "user">().notNull().default("user"),
    createdAt: createdAt(),
  },
  (t) => [index("folders_user_idx").on(t.userId)],
);

export type ActionItem = { text: string; owner?: string | null };

export const entries = pgTable(
  "entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    recordingId: uuid("recording_id").references(() => recordings.id, { onDelete: "set null" }),
    type: text("type").$type<EntryType>().notNull().default("note"),
    title: text("title").notNull(),
    summary: text("summary").notNull().default(""),
    body: text("body").notNull().default(""),
    keyPoints: jsonb("key_points").$type<string[]>().notNull().default([]),
    actionItems: jsonb("action_items").$type<ActionItem[]>().notNull().default([]),
    /** Free-text hint from the AI about which project or topic this belongs to. */
    topicHint: text("topic_hint"),
    /** null means the entry is still in the inbox. */
    folderId: uuid("folder_id").references(() => folders.id, { onDelete: "set null" }),
    filedBy: text("filed_by").$type<"ai" | "user">(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("entries_user_folder_idx").on(t.userId, t.folderId),
    index("entries_user_time_idx").on(t.userId, t.occurredAt),
  ],
);

export const reminders = pgTable(
  "reminders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    entryId: uuid("entry_id").references(() => entries.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }),
    /** True when the spoken reminder named a clock time, not only a day. */
    hasTime: boolean("has_time").notNull().default(false),
    doneAt: timestamp("done_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("reminders_user_idx").on(t.userId, t.doneAt)],
);

export const entryChunks = pgTable(
  "entry_chunks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    entryId: uuid("entry_id")
      .notNull()
      .references(() => entries.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
  },
  (t) => [index("entry_chunks_user_idx").on(t.userId), index("entry_chunks_entry_idx").on(t.entryId)],
);

export type OrganizeChanges = {
  moves: { entryId: string; from: string | null; to: string }[];
  createdFolderIds: string[];
};

export const organizeRuns = pgTable(
  "organize_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    summary: text("summary").notNull().default(""),
    changes: jsonb("changes").$type<OrganizeChanges>().notNull(),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("organize_runs_user_idx").on(t.userId, t.createdAt)],
);

export const usage = pgTable(
  "usage",
  {
    userId: text("user_id").notNull(),
    /** Calendar month in UTC, as YYYY-MM. */
    month: text("month").notNull(),
    audioSeconds: integer("audio_seconds").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.month] })],
);
