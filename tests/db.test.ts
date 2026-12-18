import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { deleteAccount, exportAccount } from "@/db/queries/account";
import {
  deleteEntry,
  getEntry,
  listEntries,
  listUserFiledExamples,
  searchEntries,
  updateEntry,
} from "@/db/queries/entries";
import {
  createFolder,
  deleteFolder,
  ensureDefaultFolders,
  listFolders,
  renameFolder,
} from "@/db/queries/folders";
import { applyOrganize, undoRun } from "@/db/queries/organize";
import {
  MAX_SEGMENT_ATTEMPTS,
  claimRecordingForFinalize,
  claimSegments,
  closeAbandonedRecordings,
  completeSegment,
  ensureRecording,
  failSegment,
  finalizeRecording,
  getRecording,
  listUnfinishedRecordings,
  markRecordingEnded,
  saveSegment,
  type NewEntry,
} from "@/db/queries/recordings";
import { listReminders, setReminderDone } from "@/db/queries/reminders";
import { addAudioSeconds, getGlobalAudioSeconds, getUserAudioSeconds } from "@/db/queries/usage";
import { recordings, segments } from "@/db/schema";
import { createTestDb, fakeEmbedding } from "./helpers/db";

const ALICE = "user_alice";
const BOB = "user_bob";

let db: Db;

beforeAll(async () => {
  db = await createTestDb();
});

function note(overrides: Partial<NewEntry> = {}): NewEntry {
  return {
    type: "idea",
    title: "An idea",
    summary: "Short summary",
    body: "Full text",
    keyPoints: ["one"],
    actionItems: [],
    topicHint: null,
    reminders: [],
    chunks: [{ content: "Full text", embedding: fakeEmbedding(1) }],
    ...overrides,
  };
}

/** Creates a finished recording with the given notes and returns their ids. */
async function seedRecording(userId: string, notes: NewEntry[]) {
  const id = randomUUID();
  await ensureRecording(db, userId, { id, startedAt: new Date(), timezone: "UTC" });
  await saveSegment(db, userId, {
    recordingId: id,
    idx: 0,
    storagePath: `${userId}/${id}/0.webm`,
    mime: "audio/webm",
    bytes: 1000,
    durationMs: 5000,
  });
  await markRecordingEnded(db, userId, id, { expectedSegments: 1, durationMs: 5000 });
  const entryIds = await finalizeRecording(db, userId, id, {
    transcript: "hello",
    language: "en",
    occurredAt: new Date(),
    entries: notes,
  });
  return { recordingId: id, entryIds };
}

describe("recording pipeline", () => {
  it("stores a segment once, even when the upload is repeated", async () => {
    const id = randomUUID();
    await ensureRecording(db, ALICE, { id, startedAt: new Date(), timezone: "UTC" });
    const segment = {
      recordingId: id,
      idx: 0,
      storagePath: "a/0.webm",
      mime: "audio/webm",
      bytes: 10,
      durationMs: 1000,
    };
    expect((await saveSegment(db, ALICE, segment)).created).toBe(true);
    expect((await saveSegment(db, ALICE, segment)).created).toBe(false);
  });

  it("never hands the same segment to two workers", async () => {
    const id = randomUUID();
    await ensureRecording(db, ALICE, { id, startedAt: new Date(), timezone: "UTC" });
    for (const idx of [0, 1]) {
      await saveSegment(db, ALICE, {
        recordingId: id,
        idx,
        storagePath: `a/${idx}.webm`,
        mime: "audio/webm",
        bytes: 10,
        durationMs: 1000,
      });
    }
    const [first, second] = await Promise.all([
      claimSegments(db, ALICE, id),
      claimSegments(db, ALICE, id),
    ]);
    expect(first.length + second.length).toBe(2);
    expect(await claimSegments(db, ALICE, id)).toHaveLength(0);
  });

  it("waits for every segment before the final step, then runs it once", async () => {
    const id = randomUUID();
    await ensureRecording(db, ALICE, { id, startedAt: new Date(), timezone: "UTC" });
    await saveSegment(db, ALICE, {
      recordingId: id,
      idx: 0,
      storagePath: "a/0.webm",
      mime: "audio/webm",
      bytes: 10,
      durationMs: 1000,
    });
    await markRecordingEnded(db, ALICE, id, { expectedSegments: 2, durationMs: 2000 });

    // Second segment has not arrived yet.
    const [claimed] = await claimSegments(db, ALICE, id);
    await completeSegment(db, ALICE, claimed.id, "part one");
    expect(await claimRecordingForFinalize(db, ALICE, id)).toBeNull();

    await saveSegment(db, ALICE, {
      recordingId: id,
      idx: 1,
      storagePath: "a/1.webm",
      mime: "audio/webm",
      bytes: 10,
      durationMs: 1000,
    });
    // Arrived but not transcribed yet.
    expect(await claimRecordingForFinalize(db, ALICE, id)).toBeNull();

    const [second] = await claimSegments(db, ALICE, id);
    await completeSegment(db, ALICE, second.id, "part two");

    const ready = await claimRecordingForFinalize(db, ALICE, id);
    expect(ready?.segments.map((segment) => segment.transcript)).toEqual(["part one", "part two"]);
    // A second request arriving at the same moment gets nothing.
    expect(await claimRecordingForFinalize(db, ALICE, id)).toBeNull();
  });

  it("gives up on a segment after the allowed attempts and still finishes", async () => {
    const id = randomUUID();
    await ensureRecording(db, ALICE, { id, startedAt: new Date(), timezone: "UTC" });
    await saveSegment(db, ALICE, {
      recordingId: id,
      idx: 0,
      storagePath: "a/0.webm",
      mime: "audio/webm",
      bytes: 10,
      durationMs: 1000,
    });
    await markRecordingEnded(db, ALICE, id, { expectedSegments: 1, durationMs: 1000 });
    for (let attempt = 0; attempt < MAX_SEGMENT_ATTEMPTS; attempt++) {
      const [claimed] = await claimSegments(db, ALICE, id);
      expect(claimed).toBeDefined();
      await failSegment(db, ALICE, claimed.id, "boom");
    }
    expect(await claimSegments(db, ALICE, id)).toHaveLength(0);
    expect(await claimRecordingForFinalize(db, ALICE, id)).not.toBeNull();
  });

  it("closes a recording whose phone went silent", async () => {
    const id = randomUUID();
    await ensureRecording(db, ALICE, { id, startedAt: new Date(), timezone: "UTC" });
    await saveSegment(db, ALICE, {
      recordingId: id,
      idx: 0,
      storagePath: "a/0.webm",
      mime: "audio/webm",
      bytes: 10,
      durationMs: 4000,
    });
    expect(await closeAbandonedRecordings(db, ALICE)).toBe(0);

    const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000);
    await db.update(segments).set({ createdAt: threeHoursAgo }).where(eq(segments.recordingId, id));
    await db.update(recordings).set({ createdAt: threeHoursAgo }).where(eq(recordings.id, id));

    expect(await closeAbandonedRecordings(db, ALICE)).toBe(1);
    const recording = await getRecording(db, ALICE, id);
    expect(recording?.status).toBe("ended");
    expect(recording?.expectedSegments).toBe(1);
    expect(recording?.durationMs).toBe(4000);
  });

  it("saves notes, reminders and search text in one go", async () => {
    const due = new Date("2030-01-02T09:00:00Z");
    const { entryIds, recordingId } = await seedRecording(ALICE, [
      note({ title: "Call the bank", type: "task", reminders: [{ text: "Call the bank", dueAt: due, hasTime: true }] }),
      note({ title: "Second topic" }),
    ]);
    expect(entryIds).toHaveLength(2);
    const entry = await getEntry(db, ALICE, entryIds[0]);
    expect(entry?.reminders[0].dueAt?.toISOString()).toBe(due.toISOString());
    expect(entry?.recording?.segmentCount).toBe(1);
    expect(entry?.recording?.parts).toEqual([{ idx: 0, durationMs: 5000 }]);
    expect((await getRecording(db, ALICE, recordingId))?.status).toBe("ready");
    const unfinished = await listUnfinishedRecordings(db, ALICE);
    expect(unfinished.find((row) => row.id === recordingId)).toBeUndefined();
  });
});

describe("finding notes", () => {
  it("finds a note by words that only appear in its actions or key points", async () => {
    const user = "user_search";
    const { entryIds } = await seedRecording(user, [
      note({
        title: "Supplier meeting",
        body: "We agreed on the discount.",
        keyPoints: ["Twelve percent off for two years"],
        actionItems: [{ text: "Send the draft contract", owner: "Maria" }],
      }),
      note({ title: "Something else", keyPoints: [] }),
    ]);
    const titles = async (query: string) => (await listEntries(db, user, { query })).map((entry) => entry.id);
    expect(await titles("draft contract")).toEqual([entryIds[0]]);
    expect(await titles("maria")).toEqual([entryIds[0]]);
    expect(await titles("twelve percent")).toEqual([entryIds[0]]);
    expect(await titles("nothing like this")).toEqual([]);
    // A percent sign is searched for as itself, not as "anything".
    expect(await titles("%")).toEqual([]);
  });
});

describe("one user can never reach another user's data", () => {
  it("blocks reading, changing and deleting notes", async () => {
    const { entryIds, recordingId } = await seedRecording(ALICE, [note({ title: "Alice's secret" })]);
    const entryId = entryIds[0];

    expect(await getEntry(db, BOB, entryId)).toBeNull();
    expect(await updateEntry(db, BOB, entryId, { title: "hacked" })).toBeNull();
    expect(await deleteEntry(db, BOB, entryId)).toBe(false);
    expect((await listEntries(db, BOB)).some((entry) => entry.id === entryId)).toBe(false);
    expect(await getRecording(db, BOB, recordingId)).toBeNull();

    expect((await getEntry(db, ALICE, entryId))?.title).toBe("Alice's secret");
  });

  it("refuses to attach audio to someone else's recording", async () => {
    const { recordingId } = await seedRecording(ALICE, [note()]);
    const hijack = await ensureRecording(db, BOB, {
      id: recordingId,
      startedAt: new Date(),
      timezone: "UTC",
    });
    expect(hijack).toBeNull();
  });

  it("keeps folders and reminders private", async () => {
    await ensureDefaultFolders(db, ALICE);
    const [aliceFolder] = await listFolders(db, ALICE);
    const { entryIds } = await seedRecording(BOB, [
      note({ reminders: [{ text: "Bob's reminder", dueAt: null, hasTime: false }] }),
    ]);

    expect(await renameFolder(db, BOB, aliceFolder.id, "mine now")).toBeNull();
    expect(await deleteFolder(db, BOB, aliceFolder.id)).toBe(false);
    // Bob cannot file his own note into Alice's folder either.
    expect(await updateEntry(db, BOB, entryIds[0], { folderId: aliceFolder.id })).toBeNull();
    expect(await createFolder(db, BOB, { name: "Sneaky", parentId: aliceFolder.id })).toBeNull();

    const bobReminder = (await listReminders(db, BOB)).open[0];
    expect(await setReminderDone(db, ALICE, bobReminder.id, true)).toBeNull();
    expect((await listReminders(db, ALICE)).open.some((r) => r.id === bobReminder.id)).toBe(false);
  });

  it("only searches the asking user's notes", async () => {
    await seedRecording(ALICE, [
      note({ title: "Alice pricing", chunks: [{ content: "pricing", embedding: fakeEmbedding(42) }] }),
    ]);
    await seedRecording(BOB, [
      note({ title: "Bob pricing", chunks: [{ content: "pricing", embedding: fakeEmbedding(42) }] }),
    ]);
    const hits = await searchEntries(db, BOB, fakeEmbedding(42), 5);
    expect(hits[0].title).toBe("Bob pricing");
    expect(hits.every((hit) => !hit.title.startsWith("Alice"))).toBe(true);
  });

  it("deleting an account removes that user's data and nobody else's", async () => {
    const carol = "user_carol";
    const { entryIds } = await seedRecording(carol, [note({ title: "Carol's note" })]);
    await addAudioSeconds(db, carol, 120);
    const globalBefore = await getGlobalAudioSeconds(db);
    const aliceBefore = (await listEntries(db, ALICE)).length;

    const audioPaths = await deleteAccount(db, carol);
    expect(audioPaths).toHaveLength(1);
    expect(await getEntry(db, carol, entryIds[0])).toBeNull();
    expect((await exportAccount(db, carol)).notes).toHaveLength(0);
    expect((await listEntries(db, ALICE)).length).toBe(aliceBefore);
    // The anonymous total still counts towards the global budget.
    expect(await getGlobalAudioSeconds(db)).toBe(globalBefore);
    expect(await getUserAudioSeconds(db, carol)).toBe(0);
  });
});

describe("organize", () => {
  const DAN = "user_dan";

  it("files inbox notes, creates folders, and can be undone", async () => {
    await ensureDefaultFolders(db, DAN);
    const all = await listFolders(db, DAN);
    const projects = all.find((folder) => folder.name === "Projects")!;
    const general = all.find((folder) => folder.name === "General")!;
    const { entryIds } = await seedRecording(DAN, [
      note({ title: "Ideaguru launch" }),
      note({ title: "Ideaguru pricing" }),
      note({ title: "Random thought" }),
    ]);

    const run = await applyOrganize(
      db,
      DAN,
      {
        newFolders: [
          { key: "new:ideaguru", name: "Ideaguru", parentRef: projects.id },
          // Asked for again with different capitals: must not create a second folder.
          { key: "new:ideaguru-again", name: "ideaguru", parentRef: projects.id },
          // Never used by any note: must not be created at all.
          { key: "new:unused", name: "Unused", parentRef: null },
        ],
        assignments: [
          { entryId: entryIds[0], folderRef: "new:ideaguru" },
          { entryId: entryIds[1], folderRef: "new:ideaguru-again" },
          { entryId: entryIds[2], folderRef: general.id },
        ],
      },
      "Filed 3 notes",
    );

    expect(run.changes.moves).toHaveLength(3);
    expect(run.changes.createdFolderIds).toHaveLength(1);
    expect((await listFolders(db, DAN)).some((folder) => folder.name === "Unused")).toBe(false);
    expect(await listEntries(db, DAN, { folder: "inbox" })).toHaveLength(0);
    const ideaguru = run.changes.createdFolderIds[0];
    expect(await listEntries(db, DAN, { folder: ideaguru })).toHaveLength(2);

    // The user moves one note by hand after the run.
    await updateEntry(db, DAN, entryIds[1], { folderId: general.id });
    const examples = await listUserFiledExamples(db, DAN);
    expect(examples.map((example) => example.title)).toContain("Ideaguru pricing");

    const undone = await undoRun(db, DAN, run.id);
    expect(undone?.restored).toBe(2);
    const inbox = await listEntries(db, DAN, { folder: "inbox" });
    expect(inbox.map((entry) => entry.title).sort()).toEqual(["Ideaguru launch", "Random thought"]);
    // The hand-moved note stays where the user put it.
    expect((await getEntry(db, DAN, entryIds[1]))?.folderId).toBe(general.id);
    // The folder the run created is gone because it is empty again.
    expect((await listFolders(db, DAN)).some((folder) => folder.id === ideaguru)).toBe(false);
    // A run can only be undone once.
    expect(await undoRun(db, DAN, run.id)).toBeNull();
  });

  it("ignores notes and folders that belong to someone else", async () => {
    await ensureDefaultFolders(db, ALICE);
    const aliceFolder = (await listFolders(db, ALICE))[0];
    const { entryIds: aliceEntries } = await seedRecording(ALICE, [note({ title: "Alice inbox note" })]);
    const { entryIds: danEntries } = await seedRecording(DAN, [note({ title: "Dan inbox note" })]);
    const danFolder = (await listFolders(db, DAN))[0];

    const run = await applyOrganize(db, DAN, {
      newFolders: [{ key: "new:inside-alice", name: "Sneaky", parentRef: aliceFolder.id }],
      assignments: [
        { entryId: aliceEntries[0], folderRef: danFolder.id },
        { entryId: danEntries[0], folderRef: aliceFolder.id },
        { entryId: danEntries[0], folderRef: "new:inside-alice" },
        { entryId: danEntries[0], folderRef: "not-a-real-folder" },
      ],
    });
    expect(run.changes.moves).toHaveLength(0);
    expect((await getEntry(db, ALICE, aliceEntries[0]))?.folderId).toBeNull();
    expect((await getEntry(db, DAN, danEntries[0]))?.folderId).toBeNull();
    expect(await undoRun(db, ALICE, run.id)).toBeNull();
    expect((await listFolders(db, ALICE)).some((folder) => folder.name === "Sneaky")).toBe(false);
  });

  it("can create a new folder inside another new folder", async () => {
    const user = "user_nested";
    const { entryIds } = await seedRecording(user, [note({ title: "Deep note" })]);
    const run = await applyOrganize(db, user, {
      newFolders: [
        { key: "new:child", name: "Q1 plan", parentRef: "new:parent" },
        { key: "new:parent", name: "Clients", parentRef: null },
      ],
      assignments: [{ entryId: entryIds[0], folderRef: "new:child" }],
    });
    expect(run.changes.createdFolderIds).toHaveLength(2);
    const all = await listFolders(db, user);
    const child = all.find((folder) => folder.name === "Q1 plan")!;
    expect(all.find((folder) => folder.id === child.parentId)?.name).toBe("Clients");

    await undoRun(db, user, run.id);
    expect(await listFolders(db, user)).toHaveLength(0);
  });
});

describe("usage", () => {
  it("adds up recorded time per user per month", async () => {
    const erin = "user_erin";
    await addAudioSeconds(db, erin, 61.2);
    await addAudioSeconds(db, erin, 30);
    expect(await getUserAudioSeconds(db, erin)).toBe(92);
    expect(await getUserAudioSeconds(db, erin, new Date("2000-01-15T00:00:00Z"))).toBe(0);
  });
});
