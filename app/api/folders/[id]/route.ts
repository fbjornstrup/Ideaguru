import { getDb } from "@/db/client";
import { deleteFolder, renameFolder } from "@/db/queries/folders";
import { requireUserId } from "@/lib/auth/server";
import { HttpError, json, readJson, requireUuid, route } from "@/lib/server/http";

type Context = { params: Promise<{ id: string }> };

export const PATCH = route(async (request: Request, context: Context) => {
  const userId = await requireUserId();
  const body = await readJson<{ name?: unknown }>(request);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) throw new HttpError(400, "bad_request", "A folder needs a name.");
  const folder = await renameFolder(await getDb(), userId, requireUuid((await context.params).id), name);
  if (!folder) throw new HttpError(404, "not_found", "Folder not found.");
  return json({ folder });
});

export const DELETE = route(async (_request: Request, context: Context) => {
  const userId = await requireUserId();
  const deleted = await deleteFolder(await getDb(), userId, requireUuid((await context.params).id));
  if (!deleted) throw new HttpError(404, "not_found", "Folder not found.");
  return json({ ok: true });
});
