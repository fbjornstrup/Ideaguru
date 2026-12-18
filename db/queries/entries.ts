import { and, asc, cosineDistance, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Db } from "../client";
import { entries, entryChunks, recordings, reminders, segments, type EntryType } from "../schema";
import { getFolder } from "./folders";

const listColumns = {
  id: entries.id,
  type: entries.type,
  title: entries.title,
  summary: entries.summary,
  folderId: entries.folderId,
  occurredAt: entries.occurredAt,
};

export type EntryListItem = {
  id: string;
  type: EntryType;
  title: string;
  summary: string;
  folderId: string | null;
  occurredAt: Date;
};

export async function listEntries(
  db: Db,
  userId: string,
  filter: { folder?: string | null; query?: string; limit?: number } = {},
): Promise<EntryListItem[]> {
  const conditions = [eq(entries.userId, userId)];
  if (filter.folder === "inbox") conditions.push(isNull(entries.folderId));
  else if (filter.folder) conditions.push(eq(entries.folderId, filter.folder));
  const query = filter.query?.trim();
  if (query) {
    const pattern = `%${query.replace(/[%_\\]/g, (match) => `\\${match}`)}%`;
    conditions.push(
      or(
        ilike(entries.title, pattern),
        ilike(entries.summary, pattern),
        ilike(entries.body, pattern),
        // Actions and key points are stored as lists; search their text too.
        sql`${entries.actionItems}::text ilike ${pattern}`,
        sql`${entries.keyPoints}::text ilike ${pattern}`,
      )!,
    );
  }
  return db
    .select(listColumns)
    .from(entries)
    .where(and(...conditions))
    .orderBy(desc(entries.occurredAt), desc(entries.createdAt))
    .limit(Math.min(filter.limit ?? 200, 500));
}

export async function getEntry(db: Db, userId: string, id: string) {
  const [entry] = await db
    .select()
    .from(entries)
    .where(and(eq(entries.id, id), eq(entries.userId, userId)));
  if (!entry) return null;
  const entryReminders = await db
    .select()
    .from(reminders)
    .where(and(eq(reminders.entryId, id), eq(reminders.userId, userId)))
    .orderBy(asc(reminders.createdAt));
  let recording: {
    id: string;
    transcript: string | null;
    durationMs: number;
    segmentCount: number;
    /** The audio pieces in playing order, with the length of each. */
    parts: { idx: number; durationMs: number }[];
  } | null = null;
  if (entry.recordingId) {
    const [row] = await db
      .select({
        id: recordings.id,
        transcript: recordings.transcript,
        durationMs: recordings.durationMs,
      })
      .from(recordings)
      .where(and(eq(recordings.id, entry.recordingId), eq(recordings.userId, userId)));
    if (row) {
      const parts = await db
        .select({ idx: segments.idx, durationMs: segments.durationMs })
        .from(segments)
        .where(and(eq(segments.recordingId, row.id), eq(segments.userId, userId)))
        .orderBy(asc(segments.idx));
      recording = { ...row, segmentCount: parts.length, parts };
    }
  }
  return { ...entry, reminders: entryReminders, recording };
}

export async function updateEntry(
  db: Db,
  userId: string,
  id: string,
  patch: { title?: string; body?: string; type?: EntryType; folderId?: string | null },
) {
  const values: Partial<typeof entries.$inferInsert> = { updatedAt: new Date() };
  if (patch.title !== undefined) values.title = patch.title.trim().slice(0, 200) || "Untitled";
  if (patch.body !== undefined) values.body = patch.body;
  if (patch.type !== undefined) values.type = patch.type;
  if (patch.folderId !== undefined) {
    if (patch.folderId !== null) {
      const folder = await getFolder(db, userId, patch.folderId);
      if (!folder) return null;
    }
    values.folderId = patch.folderId;
    // A move made by hand is remembered so the organizer can learn from it.
    values.filedBy = patch.folderId === null ? null : "user";
  }
  const [row] = await db
    .update(entries)
    .set(values)
    .where(and(eq(entries.id, id), eq(entries.userId, userId)))
    .returning();
  return row ?? null;
}

export async function deleteEntry(db: Db, userId: string, id: string) {
  const deleted = await db
    .delete(entries)
    .where(and(eq(entries.id, id), eq(entries.userId, userId)))
    .returning({ id: entries.id });
  return deleted.length > 0;
}

/** Everything in the inbox, oldest first, for the organizer. */
export async function listInboxForOrganize(db: Db, userId: string, limit = 300) {
  return db
    .select({
      id: entries.id,
      type: entries.type,
      title: entries.title,
      summary: entries.summary,
      topicHint: entries.topicHint,
    })
    .from(entries)
    .where(and(eq(entries.userId, userId), isNull(entries.folderId)))
    .orderBy(asc(entries.occurredAt))
    .limit(limit);
}

/** Recent notes the user filed by hand: examples of how they like things sorted. */
export async function listUserFiledExamples(db: Db, userId: string, limit = 20) {
  return db
    .select({ title: entries.title, type: entries.type, folderId: entries.folderId })
    .from(entries)
    .where(and(eq(entries.userId, userId), eq(entries.filedBy, "user"), isNotNull(entries.folderId)))
    .orderBy(desc(entries.updatedAt))
    .limit(limit);
}

/** A few titles per folder so the organizer can see what each folder holds. */
export async function sampleTitlesByFolder(db: Db, userId: string, perFolder = 4) {
  const rows = await db
    .select({ folderId: entries.folderId, title: entries.title })
    .from(entries)
    .where(and(eq(entries.userId, userId), isNotNull(entries.folderId)))
    .orderBy(desc(entries.occurredAt))
    .limit(400);
  const samples = new Map<string, string[]>();
  for (const row of rows) {
    const list = samples.get(row.folderId!) ?? [];
    if (list.length < perFolder) list.push(row.title);
    samples.set(row.folderId!, list);
  }
  return samples;
}

export type SearchHit = {
  entryId: string;
  title: string;
  type: EntryType;
  occurredAt: Date;
  content: string;
  distance: number;
};

/** Meaning-based search across one user's notes. */
export async function searchEntries(
  db: Db,
  userId: string,
  embedding: number[],
  limit = 8,
): Promise<SearchHit[]> {
  const distance = cosineDistance(entryChunks.embedding, embedding);
  const rows = await db
    .select({
      entryId: entries.id,
      title: entries.title,
      type: entries.type,
      occurredAt: entries.occurredAt,
      content: entryChunks.content,
      distance: sql<number>`${distance}`,
    })
    .from(entryChunks)
    .innerJoin(entries, eq(entries.id, entryChunks.entryId))
    .where(and(eq(entryChunks.userId, userId), eq(entries.userId, userId)))
    .orderBy(distance)
    .limit(limit * 3);
  // Keep the best chunk per note so one long note cannot crowd out the rest.
  const best = new Map<string, SearchHit>();
  for (const row of rows) {
    if (!best.has(row.entryId)) best.set(row.entryId, { ...row, distance: Number(row.distance) });
  }
  return [...best.values()].slice(0, limit);
}

export async function listEntriesByIds(db: Db, userId: string, ids: string[]) {
  if (ids.length === 0) return [];
  return db
    .select(listColumns)
    .from(entries)
    .where(and(eq(entries.userId, userId), inArray(entries.id, ids)));
}
