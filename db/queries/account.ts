import { asc, eq, sql } from "drizzle-orm";
import type { Db } from "../client";
import {
  entries,
  entryChunks,
  folders,
  organizeRuns,
  profiles,
  recordings,
  reminders,
  segments,
  usage,
} from "../schema";
import { folderPaths } from "./folders";

/** Usage of deleted accounts is kept under this id, with no link to a person. */
export const DELETED_USER = "deleted-accounts";

/** Everything a user has stored, in a readable shape, for "export my data". */
export async function exportAccount(db: Db, userId: string) {
  const allFolders = await db.select().from(folders).where(eq(folders.userId, userId));
  const paths = folderPaths(allFolders);
  const allEntries = await db
    .select()
    .from(entries)
    .where(eq(entries.userId, userId))
    .orderBy(asc(entries.occurredAt));
  const allReminders = await db.select().from(reminders).where(eq(reminders.userId, userId));
  const allRecordings = await db
    .select({
      id: recordings.id,
      startedAt: recordings.startedAt,
      durationMs: recordings.durationMs,
      transcript: recordings.transcript,
    })
    .from(recordings)
    .where(eq(recordings.userId, userId))
    .orderBy(asc(recordings.startedAt));

  return {
    exportedAt: new Date().toISOString(),
    folders: allFolders.map((folder) => ({ id: folder.id, path: paths.get(folder.id) })),
    notes: allEntries.map((entry) => ({
      id: entry.id,
      type: entry.type,
      title: entry.title,
      summary: entry.summary,
      body: entry.body,
      keyPoints: entry.keyPoints,
      actionItems: entry.actionItems,
      folder: entry.folderId ? (paths.get(entry.folderId) ?? null) : null,
      recordedAt: entry.occurredAt,
      recordingId: entry.recordingId,
    })),
    reminders: allReminders.map((reminder) => ({
      text: reminder.text,
      dueAt: reminder.dueAt,
      doneAt: reminder.doneAt,
      noteId: reminder.entryId,
    })),
    recordings: allRecordings,
  };
}

/**
 * Removes every row belonging to a user. Returns the audio file paths so the
 * caller can delete those from storage too.
 */
export async function deleteAccount(db: Db, userId: string) {
  const audio = await db
    .select({ storagePath: segments.storagePath })
    .from(segments)
    .where(eq(segments.userId, userId));
  await db.transaction(async (tx) => {
    await tx.delete(entryChunks).where(eq(entryChunks.userId, userId));
    await tx.delete(reminders).where(eq(reminders.userId, userId));
    await tx.delete(entries).where(eq(entries.userId, userId));
    await tx.delete(segments).where(eq(segments.userId, userId));
    await tx.delete(recordings).where(eq(recordings.userId, userId));
    await tx.delete(folders).where(eq(folders.userId, userId));
    await tx.delete(organizeRuns).where(eq(organizeRuns.userId, userId));
    // Keep the anonymous monthly total so the global budget stays accurate.
    const used = await tx.select().from(usage).where(eq(usage.userId, userId));
    for (const row of used) {
      await tx
        .insert(usage)
        .values({ userId: DELETED_USER, month: row.month, audioSeconds: row.audioSeconds })
        .onConflictDoUpdate({
          target: [usage.userId, usage.month],
          set: { audioSeconds: sql`${usage.audioSeconds} + ${row.audioSeconds}` },
        });
    }
    await tx.delete(usage).where(eq(usage.userId, userId));
    await tx.delete(profiles).where(eq(profiles.userId, userId));
  });
  return audio.map((row) => row.storagePath);
}
