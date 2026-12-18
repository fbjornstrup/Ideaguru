import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "../client";
import { entries, folders, organizeRuns, type OrganizeChanges } from "../schema";
import { createFolder, findFolderByName, getFolder } from "./folders";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A folder the organizer wants to create. `key` is how assignments refer to it. */
export type NewFolderSpec = {
  key: string;
  name: string;
  /** An existing folder id, the key of another new folder, or null for the top level. */
  parentRef: string | null;
  description?: string;
};

export type OrganizePlan = {
  newFolders: NewFolderSpec[];
  /** `folderRef` is an existing folder id or the key of a new folder. */
  assignments: { entryId: string; folderRef: string }[];
};

/**
 * Files inbox notes into folders and records exactly what changed, so the run
 * can be undone. Notes that are no longer in the inbox are left alone, and new
 * folders are only created when a note actually goes into them.
 */
export async function applyOrganize(db: Db, userId: string, plan: OrganizePlan, summary = "") {
  return db.transaction(async (tx) => {
    const changes: OrganizeChanges = { moves: [], createdFolderIds: [] };
    const specs = new Map(plan.newFolders.map((spec) => [spec.key, spec]));
    const resolved = new Map<string, string | null>();

    /** Turns a reference into a real folder id, creating new folders on the way. */
    async function resolve(ref: string, depth = 0): Promise<string | null> {
      if (resolved.has(ref)) return resolved.get(ref)!;
      let folderId: string | null = null;
      const spec = specs.get(ref);
      if (!spec) {
        folderId = UUID.test(ref) ? ((await getFolder(tx, userId, ref))?.id ?? null) : null;
      } else if (depth < 5 && spec.name.trim()) {
        const parentId = spec.parentRef === null ? null : await resolve(spec.parentRef, depth + 1);
        if (spec.parentRef === null || parentId) {
          const existing = await findFolderByName(tx, userId, parentId, spec.name.trim());
          if (existing) {
            folderId = existing.id;
          } else {
            const created = await createFolder(tx, userId, {
              name: spec.name,
              parentId,
              description: spec.description,
              createdBy: "ai",
            });
            if (created) {
              folderId = created.id;
              changes.createdFolderIds.push(created.id);
            }
          }
        }
      }
      resolved.set(ref, folderId);
      return folderId;
    }

    for (const assignment of plan.assignments) {
      // Only touch notes that are really this user's and still in the inbox.
      const [entry] = await tx
        .select({ id: entries.id })
        .from(entries)
        .where(
          and(eq(entries.id, assignment.entryId), eq(entries.userId, userId), isNull(entries.folderId)),
        );
      if (!entry) continue;
      const folderId = await resolve(assignment.folderRef);
      if (!folderId) continue;
      await tx
        .update(entries)
        .set({ folderId, filedBy: "ai", updatedAt: new Date() })
        .where(and(eq(entries.id, entry.id), eq(entries.userId, userId)));
      changes.moves.push({ entryId: entry.id, from: null, to: folderId });
    }

    const [run] = await tx.insert(organizeRuns).values({ userId, summary, changes }).returning();
    return run;
  });
}

export async function setRunSummary(db: Db, userId: string, runId: string, summary: string) {
  await db
    .update(organizeRuns)
    .set({ summary })
    .where(and(eq(organizeRuns.id, runId), eq(organizeRuns.userId, userId)));
}

export async function getLatestRun(db: Db, userId: string) {
  const [run] = await db
    .select()
    .from(organizeRuns)
    .where(eq(organizeRuns.userId, userId))
    .orderBy(desc(organizeRuns.createdAt))
    .limit(1);
  return run ?? null;
}

/**
 * Puts notes back where a run found them. A note the user has since moved by
 * hand stays where they put it. Folders the run created are removed if empty.
 */
export async function undoRun(db: Db, userId: string, runId: string) {
  return db.transaction(async (tx) => {
    const [run] = await tx
      .select()
      .from(organizeRuns)
      .where(and(eq(organizeRuns.id, runId), eq(organizeRuns.userId, userId)));
    if (!run || run.undoneAt) return null;

    let restored = 0;
    for (const move of run.changes.moves) {
      const back = await tx
        .update(entries)
        .set({ folderId: move.from, filedBy: null, updatedAt: new Date() })
        .where(
          and(eq(entries.id, move.entryId), eq(entries.userId, userId), eq(entries.folderId, move.to)),
        )
        .returning({ id: entries.id });
      restored += back.length;
    }

    // Children first, so a new sub-folder does not keep its new parent alive.
    for (const folderId of [...run.changes.createdFolderIds].reverse()) {
      const [used] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(entries)
        .where(and(eq(entries.folderId, folderId), eq(entries.userId, userId)));
      const [children] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(folders)
        .where(and(eq(folders.parentId, folderId), eq(folders.userId, userId)));
      if (used.count === 0 && children.count === 0) {
        await tx.delete(folders).where(and(eq(folders.id, folderId), eq(folders.userId, userId)));
      }
    }

    await tx.update(organizeRuns).set({ undoneAt: new Date() }).where(eq(organizeRuns.id, runId));
    return { restored };
  });
}
