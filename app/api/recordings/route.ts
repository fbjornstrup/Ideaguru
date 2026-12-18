import { getDb } from "@/db/client";
import { listUnfinishedRecordings } from "@/db/queries/recordings";
import { requireUserId } from "@/lib/auth/server";
import { json, route } from "@/lib/server/http";

/** Recordings that are still being transcribed, or that failed. */
export const GET = route(async () => {
  const userId = await requireUserId();
  return json({ recordings: await listUnfinishedRecordings(await getDb(), userId) });
});
