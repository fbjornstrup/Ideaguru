import { getDb } from "@/db/client";
import { countEntriesByFolder, ensureDefaultFolders } from "@/db/queries/folders";
import { countOpenReminders } from "@/db/queries/reminders";
import { ensureProfile } from "@/db/queries/usage";
import { requireUserId } from "@/lib/auth/server";
import { json, route } from "@/lib/server/http";
import { getUsageSummary } from "@/lib/server/limits";
import { isValidTimezone } from "@/lib/time";

/** Who is signed in, how much they have used, and what is waiting for them. */
export const GET = route(async (request: Request) => {
  const userId = await requireUserId();
  const db = await getDb();
  const timezone = request.headers.get("x-timezone") ?? "";
  await ensureProfile(db, userId, isValidTimezone(timezone) ? timezone : undefined);
  await ensureDefaultFolders(db, userId);
  const [usage, counts, openReminders] = await Promise.all([
    getUsageSummary(db, userId),
    countEntriesByFolder(db, userId),
    countOpenReminders(db, userId),
  ]);
  return json({ userId, usage, inboxCount: counts.inbox ?? 0, openReminders });
});
