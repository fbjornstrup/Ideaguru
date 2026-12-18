import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "../client";
import { entries, reminders } from "../schema";

export async function listReminders(db: Db, userId: string) {
  const columns = {
    id: reminders.id,
    text: reminders.text,
    dueAt: reminders.dueAt,
    hasTime: reminders.hasTime,
    doneAt: reminders.doneAt,
    createdAt: reminders.createdAt,
    entryId: reminders.entryId,
    entryTitle: entries.title,
  };
  const open = await db
    .select(columns)
    .from(reminders)
    .leftJoin(entries, eq(entries.id, reminders.entryId))
    .where(and(eq(reminders.userId, userId), isNull(reminders.doneAt)))
    // Dated reminders first, soonest at the top; undated ones after, newest first.
    .orderBy(sql`${reminders.dueAt} asc nulls last`, desc(reminders.createdAt));
  const done = await db
    .select(columns)
    .from(reminders)
    .leftJoin(entries, eq(entries.id, reminders.entryId))
    .where(and(eq(reminders.userId, userId), isNotNull(reminders.doneAt)))
    .orderBy(desc(reminders.doneAt))
    .limit(30);
  return { open, done };
}

export async function setReminderDone(db: Db, userId: string, id: string, done: boolean) {
  const [row] = await db
    .update(reminders)
    .set({ doneAt: done ? new Date() : null })
    .where(and(eq(reminders.id, id), eq(reminders.userId, userId)))
    .returning();
  return row ?? null;
}

export async function deleteReminder(db: Db, userId: string, id: string) {
  const deleted = await db
    .delete(reminders)
    .where(and(eq(reminders.id, id), eq(reminders.userId, userId)))
    .returning({ id: reminders.id });
  return deleted.length > 0;
}

export async function countOpenReminders(db: Db, userId: string) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(reminders)
    .where(and(eq(reminders.userId, userId), isNull(reminders.doneAt)));
  return row?.count ?? 0;
}
