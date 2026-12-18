import { getDb } from "@/db/client";
import { listReminders } from "@/db/queries/reminders";
import { requireUserId } from "@/lib/auth/server";
import { json, route } from "@/lib/server/http";

export const GET = route(async () => {
  const userId = await requireUserId();
  return json(await listReminders(await getDb(), userId));
});
