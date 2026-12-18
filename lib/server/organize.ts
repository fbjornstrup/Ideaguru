import type { Db } from "@/db/client";
import { listInboxForOrganize, listUserFiledExamples, sampleTitlesByFolder } from "@/db/queries/entries";
import { ensureDefaultFolders, folderPaths, listFolders } from "@/db/queries/folders";
import { applyOrganize, setRunSummary, type NewFolderSpec, type OrganizePlan } from "@/db/queries/organize";
import type { AiProvider, OrganizeInput } from "@/lib/ai/types";

const BATCH_SIZE = 30;

function describeRun(counts: Map<string, number>) {
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  if (total === 0) return "Nothing needed filing.";
  const parts = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([path, count]) => `${count} into ${path}`);
  const list =
    parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `Filed ${total} note${total === 1 ? "" : "s"}: ${list}.`;
}

/**
 * The "Organize" button. Shows the AI the folders and the unfiled notes, lets
 * it decide where each note goes, then applies that in one undoable step.
 * Returns null when the inbox is empty.
 */
export async function runOrganize(deps: { db: Db; ai: AiProvider }, userId: string) {
  const { db, ai } = deps;
  await ensureDefaultFolders(db, userId);
  const inbox = await listInboxForOrganize(db, userId);
  if (inbox.length === 0) return null;

  const folders = await listFolders(db, userId);
  const paths = folderPaths(folders);
  const samples = await sampleTitlesByFolder(db, userId);
  const examples = (await listUserFiledExamples(db, userId)).map((example) => ({
    title: example.title,
    type: example.type,
    folderPath: paths.get(example.folderId!) ?? "",
  }));

  // The model sees short ids (f1, n1) instead of long database ids: fewer
  // tokens, and it cannot refer to anything it was not shown.
  const folderRefs = new Map<string, string>(); // short id -> real folder id or new-folder key
  const folderList: OrganizeInput["folders"] = folders.map((folder, index) => {
    const shortId = `f${index + 1}`;
    folderRefs.set(shortId, folder.id);
    return {
      id: shortId,
      path: paths.get(folder.id) ?? folder.name,
      description: folder.description,
      samples: samples.get(folder.id) ?? [],
    };
  });
  const general = folderList.find((folder) => folder.path === "General");

  const newFolders = new Map<string, NewFolderSpec>();
  const newFolderPaths = new Map<string, string>();
  const plan: OrganizePlan = { newFolders: [], assignments: [] };

  for (let start = 0; start < inbox.length; start += BATCH_SIZE) {
    const batch = inbox.slice(start, start + BATCH_SIZE);
    const noteRefs = new Map(batch.map((note, index) => [`n${start + index + 1}`, note.id]));
    const output = await ai.organize({
      folders: folderList,
      examples,
      notes: batch.map((note, index) => ({
        id: `n${start + index + 1}`,
        type: note.type,
        title: note.title,
        summary: note.summary,
        topicHint: note.topicHint,
      })),
    });

    for (const assignment of output.assignments) {
      const entryId = noteRefs.get(assignment.noteId);
      if (!entryId) continue;

      let folderRef = assignment.folderId ? folderRefs.get(assignment.folderId) : undefined;
      if (!folderRef && assignment.newFolder?.name.trim()) {
        const name = assignment.newFolder.name.trim();
        const parentShort = assignment.newFolder.parentId;
        const parentRef = parentShort ? (folderRefs.get(parentShort) ?? null) : null;
        const key = `new:${parentRef ?? "top"}/${name.toLowerCase()}`;
        if (!newFolders.has(key)) {
          newFolders.set(key, { key, name, parentRef, description: assignment.newFolder.description });
          const parentPath = parentShort ? folderList.find((folder) => folder.id === parentShort)?.path : undefined;
          const path = parentPath ? `${parentPath} › ${name}` : name;
          newFolderPaths.set(key, path);
          // Later batches can reuse this folder like any other.
          const shortId = `f${folderList.length + 1}`;
          folderRefs.set(shortId, key);
          folderList.push({ id: shortId, path, description: assignment.newFolder.description, samples: [] });
        }
        folderRef = key;
      }
      // An answer we cannot follow falls back to General, so nothing is stranded.
      folderRef ??= general ? folderRefs.get(general.id) : undefined;
      if (folderRef) plan.assignments.push({ entryId, folderRef });
    }
  }

  plan.newFolders = [...newFolders.values()];
  const run = await applyOrganize(db, userId, plan);

  // Describe what actually happened, from the real changes.
  const afterPaths = folderPaths(await listFolders(db, userId));
  const counts = new Map<string, number>();
  for (const move of run.changes.moves) {
    const path = afterPaths.get(move.to) ?? "a folder";
    counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  const summary = describeRun(counts);
  await setRunSummary(db, userId, run.id, summary);
  return { runId: run.id, summary, filed: run.changes.moves.length };
}
