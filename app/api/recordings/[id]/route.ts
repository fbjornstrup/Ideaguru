import { deleteRecording } from "@/db/queries/recordings";
import { requireUserId } from "@/lib/auth/server";
import { getDeps } from "@/lib/server/deps";
import { json, requireUuid, route } from "@/lib/server/http";

type Context = { params: Promise<{ id: string }> };

export const DELETE = route(async (_request: Request, context: Context) => {
  const userId = await requireUserId();
  const id = requireUuid((await context.params).id);
  const { db, store } = await getDeps();
  const audio = await deleteRecording(db, userId, id);
  await store.remove(audio);
  return json({ ok: true });
});
