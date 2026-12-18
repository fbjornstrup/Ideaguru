import { getDb } from "@/db/client";
import { deleteEntry, getEntry, updateEntry } from "@/db/queries/entries";
import { ENTRY_TYPES, type EntryType } from "@/db/schema";
import { requireUserId } from "@/lib/auth/server";
import { HttpError, json, readJson, requireUuid, route } from "@/lib/server/http";

type Context = { params: Promise<{ id: string }> };

export const GET = route(async (_request: Request, context: Context) => {
  const userId = await requireUserId();
  const entry = await getEntry(await getDb(), userId, requireUuid((await context.params).id));
  if (!entry) throw new HttpError(404, "not_found", "Note not found.");
  return json({ entry });
});

export const PATCH = route(async (request: Request, context: Context) => {
  const userId = await requireUserId();
  const id = requireUuid((await context.params).id);
  const body = await readJson<{ title?: unknown; body?: unknown; type?: unknown; folderId?: unknown }>(request);
  const patch: { title?: string; body?: string; type?: EntryType; folderId?: string | null } = {};
  if (typeof body.title === "string") patch.title = body.title;
  if (typeof body.body === "string") patch.body = body.body.slice(0, 200_000);
  if (typeof body.type === "string") {
    if (!(ENTRY_TYPES as readonly string[]).includes(body.type)) throw new HttpError(400, "bad_request", "Invalid type.");
    patch.type = body.type as EntryType;
  }
  if (body.folderId === null) patch.folderId = null;
  else if (typeof body.folderId === "string") patch.folderId = requireUuid(body.folderId, "folder");
  const entry = await updateEntry(await getDb(), userId, id, patch);
  if (!entry) throw new HttpError(404, "not_found", "Note or folder not found.");
  return json({ entry });
});

export const DELETE = route(async (_request: Request, context: Context) => {
  const userId = await requireUserId();
  const deleted = await deleteEntry(await getDb(), userId, requireUuid((await context.params).id));
  if (!deleted) throw new HttpError(404, "not_found", "Note not found.");
  return json({ ok: true });
});
