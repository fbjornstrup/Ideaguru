import { getDb } from "@/db/client";
import { countEntriesByFolder, createFolder, ensureDefaultFolders, folderPaths, listFolders } from "@/db/queries/folders";
import { requireUserId } from "@/lib/auth/server";
import { HttpError, json, readJson, requireUuid, route } from "@/lib/server/http";

export const GET = route(async () => {
  const userId = await requireUserId();
  const db = await getDb();
  await ensureDefaultFolders(db, userId);
  const [folders, counts] = await Promise.all([listFolders(db, userId), countEntriesByFolder(db, userId)]);
  const paths = folderPaths(folders);
  return json({
    inboxCount: counts.inbox ?? 0,
    folders: folders.map((folder) => ({
      id: folder.id,
      name: folder.name,
      parentId: folder.parentId,
      path: paths.get(folder.id) ?? folder.name,
      count: counts[folder.id] ?? 0,
    })),
  });
});

export const POST = route(async (request: Request) => {
  const userId = await requireUserId();
  const body = await readJson<{ name?: unknown; parentId?: unknown }>(request);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) throw new HttpError(400, "bad_request", "A folder needs a name.");
  const parentId = typeof body.parentId === "string" ? requireUuid(body.parentId, "parent") : null;
  const folder = await createFolder(await getDb(), userId, { name, parentId, createdBy: "user" });
  if (!folder) throw new HttpError(404, "not_found", "Parent folder not found.");
  return json({ folder });
});
