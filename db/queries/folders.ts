import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "../client";
import { entries, folders } from "../schema";

export const DEFAULT_FOLDERS: { name: string; description: string }[] = [
  { name: "Projects", description: "One sub-folder per project. Work that belongs to a named project." },
  { name: "Business", description: "Business thoughts, clients, strategy and money that are not one project." },
  { name: "Books and learning", description: "Things learned from books, podcasts, courses and talks." },
  { name: "Personal", description: "Private life, family, health and personal reflections." },
  { name: "General", description: "Anything that does not clearly belong elsewhere." },
];

export type FolderRow = typeof folders.$inferSelect;

export async function listFolders(db: Db, userId: string) {
  return db
    .select()
    .from(folders)
    .where(eq(folders.userId, userId))
    .orderBy(asc(folders.createdAt), asc(folders.name));
}

/** Gives a new user the starting folders. Does nothing if they already have any. */
export async function ensureDefaultFolders(db: Db, userId: string) {
  const existing = await db
    .select({ id: folders.id })
    .from(folders)
    .where(eq(folders.userId, userId))
    .limit(1);
  if (existing.length > 0) return;
  const base = Date.now();
  await db.insert(folders).values(
    DEFAULT_FOLDERS.map((folder, index) => ({
      userId,
      name: folder.name,
      description: folder.description,
      createdBy: "system" as const,
      // Spread the timestamps so the default order is stable.
      createdAt: new Date(base + index),
    })),
  );
}

export async function getFolder(db: Db, userId: string, id: string) {
  const [row] = await db
    .select()
    .from(folders)
    .where(and(eq(folders.id, id), eq(folders.userId, userId)));
  return row ?? null;
}

export async function findFolderByName(
  db: Db,
  userId: string,
  parentId: string | null,
  name: string,
) {
  const [row] = await db
    .select()
    .from(folders)
    .where(
      and(
        eq(folders.userId, userId),
        parentId === null ? isNull(folders.parentId) : eq(folders.parentId, parentId),
        sql`lower(${folders.name}) = lower(${name})`,
      ),
    );
  return row ?? null;
}

export async function createFolder(
  db: Db,
  userId: string,
  input: { name: string; parentId: string | null; description?: string; createdBy?: "ai" | "user" },
) {
  if (input.parentId) {
    const parent = await getFolder(db, userId, input.parentId);
    if (!parent) return null;
  }
  const existing = await findFolderByName(db, userId, input.parentId, input.name);
  if (existing) return existing;
  const [row] = await db
    .insert(folders)
    .values({
      userId,
      name: input.name.trim().slice(0, 80),
      parentId: input.parentId,
      description: input.description ?? "",
      createdBy: input.createdBy ?? "user",
    })
    .returning();
  return row;
}

export async function renameFolder(db: Db, userId: string, id: string, name: string) {
  const [row] = await db
    .update(folders)
    .set({ name: name.trim().slice(0, 80) })
    .where(and(eq(folders.id, id), eq(folders.userId, userId)))
    .returning();
  return row ?? null;
}

/** Deletes a folder. Its notes go back to the inbox and sub-folders move up a level. */
export async function deleteFolder(db: Db, userId: string, id: string) {
  const folder = await getFolder(db, userId, id);
  if (!folder) return false;
  await db.transaction(async (tx) => {
    await tx
      .update(folders)
      .set({ parentId: folder.parentId })
      .where(and(eq(folders.parentId, id), eq(folders.userId, userId)));
    await tx
      .update(entries)
      .set({ folderId: null, filedBy: null })
      .where(and(eq(entries.folderId, id), eq(entries.userId, userId)));
    await tx.delete(folders).where(and(eq(folders.id, id), eq(folders.userId, userId)));
  });
  return true;
}

/** Number of notes per folder, plus the inbox under the key "inbox". */
export async function countEntriesByFolder(db: Db, userId: string) {
  const rows = await db
    .select({ folderId: entries.folderId, count: sql<number>`count(*)::int` })
    .from(entries)
    .where(eq(entries.userId, userId))
    .groupBy(entries.folderId);
  const counts: Record<string, number> = { inbox: 0 };
  for (const row of rows) counts[row.folderId ?? "inbox"] = row.count;
  return counts;
}

/** "Projects › Ideaguru" style path for every folder id. */
export function folderPaths(all: FolderRow[]) {
  const byId = new Map(all.map((folder) => [folder.id, folder]));
  const paths = new Map<string, string>();
  for (const folder of all) {
    const parts = [folder.name];
    let parentId = folder.parentId;
    let guard = 0;
    while (parentId && guard++ < 10) {
      const parent = byId.get(parentId);
      if (!parent) break;
      parts.unshift(parent.name);
      parentId = parent.parentId;
    }
    paths.set(folder.id, parts.join(" › "));
  }
  return paths;
}
