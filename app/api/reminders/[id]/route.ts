import { getDb } from "@/db/client";
import { deleteReminder, setReminderDone } from "@/db/queries/reminders";
import { requireUserId } from "@/lib/auth/server";
import { HttpError, json, readJson, requireUuid, route } from "@/lib/server/http";

type Context = { params: Promise<{ id: string }> };

export const PATCH = route(async (request: Request, context: Context) => {
  const userId = await requireUserId();
  const body = await readJson<{ done?: unknown }>(request);
  const reminder = await setReminderDone(await getDb(), userId, requireUuid((await context.params).id), body.done === true);
  if (!reminder) throw new HttpError(404, "not_found", "Reminder not found.");
  return json({ reminder });
});

export const DELETE = route(async (_request: Request, context: Context) => {
  const userId = await requireUserId();
  const deleted = await deleteReminder(await getDb(), userId, requireUuid((await context.params).id));
  if (!deleted) throw new HttpError(404, "not_found", "Reminder not found.");
  return json({ ok: true });
});
