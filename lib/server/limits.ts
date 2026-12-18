import type { Db } from "@/db/client";
import { getGlobalAudioSeconds, getProfile, getUserAudioSeconds } from "@/db/queries/usage";

/**
 * Two brakes on cost, because one OpenAI key pays for every user:
 * a monthly allowance per person, and a ceiling for everyone combined.
 */
function minutesFromEnv(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function defaultUserSecondsLimit() {
  return minutesFromEnv("IDEAGURU_MONTHLY_MINUTES_PER_USER", 300) * 60;
}

export function globalSecondsLimit() {
  return minutesFromEnv("IDEAGURU_GLOBAL_MONTHLY_MINUTES", 20_000) * 60;
}

/** Largest audio upload we accept in one request. Vercel's own limit is 4.5 MB. */
export const MAX_SEGMENT_BYTES = 4 * 1024 * 1024;

export type UsageSummary = {
  usedSeconds: number;
  limitSeconds: number;
  /** Why new recordings cannot be processed right now, if they cannot. */
  blocked: "user_limit" | "global_limit" | null;
};

export async function getUsageSummary(db: Db, userId: string, now = new Date()): Promise<UsageSummary> {
  const [profile, usedSeconds, globalSeconds] = await Promise.all([
    getProfile(db, userId),
    getUserAudioSeconds(db, userId, now),
    getGlobalAudioSeconds(db, now),
  ]);
  const limitSeconds = profile?.monthlySecondsLimit ?? defaultUserSecondsLimit();
  let blocked: UsageSummary["blocked"] = null;
  if (usedSeconds >= limitSeconds) blocked = "user_limit";
  else if (globalSeconds >= globalSecondsLimit()) blocked = "global_limit";
  return { usedSeconds, limitSeconds, blocked };
}

/**
 * Seconds to charge for a segment. The device reports the length, but we never
 * charge less than the file size implies, so the allowance cannot be dodged.
 */
export function billableSeconds(reportedMs: number, bytes: number) {
  const reported = Math.max(0, reportedMs) / 1000;
  const impliedByFileSize = (bytes * 8) / 256_000; // assumes at most 256 kbps
  return Math.min(Math.max(reported, impliedByFileSize), 15 * 60);
}
