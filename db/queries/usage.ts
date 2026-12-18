import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../client";
import { profiles, usage } from "../schema";

export function currentMonth(now = new Date()) {
  return now.toISOString().slice(0, 7);
}

export async function addAudioSeconds(db: Db, userId: string, seconds: number, now = new Date()) {
  const rounded = Math.max(0, Math.ceil(seconds));
  if (rounded === 0) return;
  await db
    .insert(usage)
    .values({ userId, month: currentMonth(now), audioSeconds: rounded })
    .onConflictDoUpdate({
      target: [usage.userId, usage.month],
      set: { audioSeconds: sql`${usage.audioSeconds} + ${rounded}` },
    });
}

export async function getUserAudioSeconds(db: Db, userId: string, now = new Date()) {
  const [row] = await db
    .select({ audioSeconds: usage.audioSeconds })
    .from(usage)
    .where(and(eq(usage.userId, userId), eq(usage.month, currentMonth(now))));
  return row?.audioSeconds ?? 0;
}

/** Total recorded by everyone this month, for the global budget switch. */
export async function getGlobalAudioSeconds(db: Db, now = new Date()) {
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${usage.audioSeconds}), 0)::int` })
    .from(usage)
    .where(eq(usage.month, currentMonth(now)));
  return row?.total ?? 0;
}

export async function ensureProfile(db: Db, userId: string, timezone?: string) {
  await db
    .insert(profiles)
    .values({ userId, timezone: timezone ?? "UTC" })
    .onConflictDoNothing();
  if (timezone) {
    await db.update(profiles).set({ timezone }).where(eq(profiles.userId, userId));
  }
  const [row] = await db.select().from(profiles).where(eq(profiles.userId, userId));
  return row;
}

export async function getProfile(db: Db, userId: string) {
  const [row] = await db.select().from(profiles).where(eq(profiles.userId, userId));
  return row ?? null;
}
