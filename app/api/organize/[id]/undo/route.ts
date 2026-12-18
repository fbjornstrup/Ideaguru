import { getDb } from "@/db/client";
import { undoRun } from "@/db/queries/organize";
import { requireUserId } from "@/lib/auth/server";
import { HttpError, json, requireUuid, route } from "@/lib/server/http";

type Context = { params: Promise<{ id: string }> };

export const POST = route(async (_request: Request, context: Context) => {
  const userId = await requireUserId();
  const result = await undoRun(await getDb(), userId, requireUuid((await context.params).id));
  if (!result) throw new HttpError(404, "not_found", "Nothing to undo.");
  return json(result);
});
