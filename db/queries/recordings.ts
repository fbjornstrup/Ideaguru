import { and, asc, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import type { Db } from "../client";
import {
  entries,
  entryChunks,
  recordings,
  reminders,
  segments,
  type ActionItem,
  type EntryType,
} from "../schema";

export const MAX_SEGMENT_ATTEMPTS = 4;
/** A claim older than this is treated as abandoned and may be taken over. */
const STALE_CLAIM = sql`now() - interval '3 minutes'`;

export type NewSegment = {
  recordingId: string;
  idx: number;
  storagePath: string;
  mime: string;
  bytes: number;
  durationMs: number;
};

/**
 * Creates the recording on first contact and returns it. Returns null when the
 * id already belongs to a different user, so ids cannot be hijacked.
 */
export async function ensureRecording(
  db: Db,
  userId: string,
  input: { id: string; startedAt: Date; timezone: string },
) {
  await db
    .insert(recordings)
    .values({ id: input.id, userId, startedAt: input.startedAt, timezone: input.timezone })
    .onConflictDoNothing();
  const [row] = await db
    .select()
    .from(recordings)
    .where(and(eq(recordings.id, input.id), eq(recordings.userId, userId)));
  return row ?? null;
}

export async function getSegment(db: Db, userId: string, recordingId: string, idx: number) {
  const [row] = await db
    .select()
    .from(segments)
    .where(
      and(eq(segments.recordingId, recordingId), eq(segments.userId, userId), eq(segments.idx, idx)),
    );
  return row ?? null;
}

/** Stores a segment once. A repeat upload of the same index is ignored. */
export async function saveSegment(db: Db, userId: string, input: NewSegment) {
  const inserted = await db
    .insert(segments)
    .values({
      recordingId: input.recordingId,
      userId,
      idx: input.idx,
      storagePath: input.storagePath,
      mime: input.mime,
      bytes: input.bytes,
      durationMs: input.durationMs,
    })
    .onConflictDoNothing()
    .returning({ id: segments.id });
  return { created: inserted.length > 0 };
}

export async function markRecordingEnded(
  db: Db,
  userId: string,
  id: string,
  input: { expectedSegments: number; durationMs: number },
) {
  const updated = await db
    .update(recordings)
    .set({ status: "ended", expectedSegments: input.expectedSegments, durationMs: input.durationMs })
    .where(
      and(eq(recordings.id, id), eq(recordings.userId, userId), eq(recordings.status, "receiving")),
    )
    .returning({ id: recordings.id });
  return updated.length > 0;
}

/**
 * Takes ownership of segments that still need transcribing. The update is a
 * single statement, so two overlapping requests never claim the same segment.
 */
export async function claimSegments(db: Db, userId: string, recordingId: string) {
  return db
    .update(segments)
    .set({ status: "transcribing", claimedAt: sql`now()`, attempts: sql`${segments.attempts} + 1` })
    .where(
      and(
        eq(segments.recordingId, recordingId),
        eq(segments.userId, userId),
        lt(segments.attempts, MAX_SEGMENT_ATTEMPTS),
        or(
          eq(segments.status, "uploaded"),
          eq(segments.status, "failed"),
          and(eq(segments.status, "transcribing"), lt(segments.claimedAt, STALE_CLAIM)),
        ),
      ),
    )
    .returning();
}

export async function completeSegment(
  db: Db,
  userId: string,
  segmentId: string,
  transcript: string,
) {
  await db
    .update(segments)
    .set({ status: "transcribed", transcript, error: null, claimedAt: null })
    .where(and(eq(segments.id, segmentId), eq(segments.userId, userId)));
}

export async function failSegment(db: Db, userId: string, segmentId: string, error: string) {
  await db
    .update(segments)
    .set({ status: "failed", error: error.slice(0, 500), claimedAt: null })
    .where(and(eq(segments.id, segmentId), eq(segments.userId, userId)));
}

export async function listSegments(db: Db, userId: string, recordingId: string) {
  return db
    .select()
    .from(segments)
    .where(and(eq(segments.recordingId, recordingId), eq(segments.userId, userId)))
    .orderBy(asc(segments.idx));
}

/** A segment is finished when it is transcribed or has used up its attempts. */
function isSettled(segment: { status: string; attempts: number }) {
  return (
    segment.status === "transcribed" ||
    (segment.status === "failed" && segment.attempts >= MAX_SEGMENT_ATTEMPTS)
  );
}

/**
 * Claims an ended recording for the final "understand" step, but only when
 * every expected segment has arrived and settled.
 */
export async function claimRecordingForFinalize(db: Db, userId: string, id: string) {
  const all = await listSegments(db, userId, id);
  const [recording] = await db
    .select()
    .from(recordings)
    .where(and(eq(recordings.id, id), eq(recordings.userId, userId)));
  if (!recording || recording.status !== "ended") return null;
  if (recording.expectedSegments === null || all.length < recording.expectedSegments) return null;
  if (!all.every(isSettled)) return null;

  const claimed = await db
    .update(recordings)
    .set({ claimedAt: sql`now()`, attempts: sql`${recordings.attempts} + 1` })
    .where(
      and(
        eq(recordings.id, id),
        eq(recordings.userId, userId),
        eq(recordings.status, "ended"),
        or(sql`${recordings.claimedAt} is null`, lt(recordings.claimedAt, STALE_CLAIM)),
      ),
    )
    .returning();
  if (claimed.length === 0) return null;
  return { recording: claimed[0], segments: all };
}

export async function releaseRecordingClaim(db: Db, userId: string, id: string) {
  await db
    .update(recordings)
    .set({ claimedAt: null })
    .where(and(eq(recordings.id, id), eq(recordings.userId, userId)));
}

export async function failRecording(db: Db, userId: string, id: string, error: string) {
  await db
    .update(recordings)
    .set({ status: "failed", error: error.slice(0, 500), claimedAt: null })
    .where(and(eq(recordings.id, id), eq(recordings.userId, userId)));
}

export type NewEntry = {
  type: EntryType;
  title: string;
  summary: string;
  body: string;
  keyPoints: string[];
  actionItems: ActionItem[];
  topicHint: string | null;
  reminders: { text: string; dueAt: Date | null; hasTime: boolean }[];
  chunks: { content: string; embedding: number[] }[];
};

/** Writes everything the AI produced for a recording in one transaction. */
export async function finalizeRecording(
  db: Db,
  userId: string,
  id: string,
  input: { transcript: string; language: string | null; occurredAt: Date; entries: NewEntry[] },
) {
  return db.transaction(async (tx) => {
    const createdIds: string[] = [];
    for (const entry of input.entries) {
      const [row] = await tx
        .insert(entries)
        .values({
          userId,
          recordingId: id,
          type: entry.type,
          title: entry.title,
          summary: entry.summary,
          body: entry.body,
          keyPoints: entry.keyPoints,
          actionItems: entry.actionItems,
          topicHint: entry.topicHint,
          occurredAt: input.occurredAt,
        })
        .returning({ id: entries.id });
      createdIds.push(row.id);
      if (entry.reminders.length > 0) {
        await tx.insert(reminders).values(
          entry.reminders.map((reminder) => ({
            userId,
            entryId: row.id,
            text: reminder.text,
            dueAt: reminder.dueAt,
            hasTime: reminder.hasTime,
          })),
        );
      }
      if (entry.chunks.length > 0) {
        await tx.insert(entryChunks).values(
          entry.chunks.map((chunk) => ({
            userId,
            entryId: row.id,
            content: chunk.content,
            embedding: chunk.embedding,
          })),
        );
      }
    }
    await tx
      .update(recordings)
      .set({
        status: "ready",
        transcript: input.transcript,
        language: input.language,
        error: null,
        claimedAt: null,
      })
      .where(and(eq(recordings.id, id), eq(recordings.userId, userId)));
    return createdIds;
  });
}

/** Recordings that are not finished yet, newest first. */
export async function listUnfinishedRecordings(db: Db, userId: string) {
  return db
    .select({
      id: recordings.id,
      status: recordings.status,
      startedAt: recordings.startedAt,
      durationMs: recordings.durationMs,
      error: recordings.error,
    })
    .from(recordings)
    .where(
      and(eq(recordings.userId, userId), inArray(recordings.status, ["receiving", "ended", "failed"])),
    )
    .orderBy(desc(recordings.startedAt));
}

/**
 * Recordings whose client went quiet without saying it was done (for example
 * the phone died). After two hours of silence we close them with what arrived.
 */
export async function closeAbandonedRecordings(db: Db, userId: string) {
  const stale = await db
    .select({
      id: recordings.id,
      count: sql<number>`count(${segments.id})::int`,
      durationMs: sql<number>`coalesce(sum(${segments.durationMs}), 0)::int`,
    })
    .from(recordings)
    .leftJoin(segments, eq(segments.recordingId, recordings.id))
    .where(and(eq(recordings.userId, userId), eq(recordings.status, "receiving")))
    .groupBy(recordings.id)
    .having(
      sql`coalesce(max(${segments.createdAt}), max(${recordings.createdAt})) < now() - interval '2 hours'`,
    );
  for (const row of stale) {
    if (row.count === 0) {
      await failRecording(db, userId, row.id, "No audio arrived for this recording.");
    } else {
      await markRecordingEnded(db, userId, row.id, {
        expectedSegments: row.count,
        durationMs: row.durationMs,
      });
    }
  }
  return stale.length;
}

export async function getRecording(db: Db, userId: string, id: string) {
  const [row] = await db
    .select()
    .from(recordings)
    .where(and(eq(recordings.id, id), eq(recordings.userId, userId)));
  return row ?? null;
}

export async function deleteRecording(db: Db, userId: string, id: string) {
  const paths = await db
    .select({ storagePath: segments.storagePath })
    .from(segments)
    .where(and(eq(segments.recordingId, id), eq(segments.userId, userId)));
  await db.delete(recordings).where(and(eq(recordings.id, id), eq(recordings.userId, userId)));
  return paths.map((row) => row.storagePath);
}

/**
 * Every user who has unfinished recordings. This is the only query that looks
 * across users; it returns ids only and is used by the scheduled sweep.
 */
export async function listUsersWithUnfinishedRecordings(db: Db, limit = 200) {
  const rows = await db
    .selectDistinct({ userId: recordings.userId })
    .from(recordings)
    .where(inArray(recordings.status, ["receiving", "ended"]))
    .limit(limit);
  return rows.map((row) => row.userId);
}
