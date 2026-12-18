import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { getEntry, listEntries, updateEntry } from "@/db/queries/entries";
import { folderPaths, listFolders } from "@/db/queries/folders";
import { undoRun } from "@/db/queries/organize";
import { markRecordingEnded } from "@/db/queries/recordings";
import { createFakeProvider } from "@/lib/ai/fake";
import type { AiProvider, ChatEvent, OrganizeInput } from "@/lib/ai/types";
import { streamChat } from "@/lib/server/chat";
import { runOrganize } from "@/lib/server/organize";
import { ingestSegment, processRecording } from "@/lib/server/pipeline";
import { localStore } from "@/lib/storage";
import { createTestDb } from "./helpers/db";

let db: Db;
const store = localStore(mkdtempSync(path.join(tmpdir(), "ideaguru-audio-")));

beforeAll(async () => {
  db = await createTestDb();
});

/** Records one voice note that "says" the given text and returns its note ids. */
async function say(userId: string, text: string) {
  const ai: AiProvider = { ...createFakeProvider(), transcribe: async () => text };
  const deps = { db, store, ai };
  const recordingId = randomUUID();
  await ingestSegment(deps, userId, {
    recordingId,
    idx: 0,
    data: new Uint8Array(500).fill(1).buffer,
    mime: "audio/webm",
    durationMs: 10_000,
    startedAt: new Date(),
    timezone: "UTC",
  });
  await markRecordingEnded(db, userId, recordingId, { expectedSegments: 1, durationMs: 10_000 });
  await processRecording(deps, userId, recordingId);
}

async function pathsOf(userId: string) {
  const paths = folderPaths(await listFolders(db, userId));
  const notes = await listEntries(db, userId);
  return Object.fromEntries(notes.map((note) => [note.title, note.folderId ? paths.get(note.folderId) : "inbox"]));
}

describe("the Organize button", () => {
  it("sorts the inbox into folders, creates project folders, and reports what it did", async () => {
    const user = "user_org";
    await say(user, "I have an idea for project Ideaguru about a calmer home screen.");
    await say(user, "Another idea for project Ideaguru is weekly summaries.");
    await say(user, "The book Deep Work says the author blocks four hours every morning.");
    await say(user, "My family holiday should be in July this year.");

    const result = await runOrganize({ db, ai: createFakeProvider() }, user);

    expect(result?.filed).toBe(4);
    expect(result?.summary).toMatch(/^Filed 4 notes: 2 into Projects › Ideaguru/);
    const paths = Object.values(await pathsOf(user)).sort();
    expect(paths).toEqual(["Books and learning", "Personal", "Projects › Ideaguru", "Projects › Ideaguru"]);
    expect(await listEntries(db, user, { folder: "inbox" })).toHaveLength(0);

    // Pressing it again with nothing new does nothing.
    expect(await runOrganize({ db, ai: createFakeProvider() }, user)).toBeNull();

    // Undo puts everything back and removes the folder it invented.
    await undoRun(db, user, result!.runId);
    expect(await listEntries(db, user, { folder: "inbox" })).toHaveLength(4);
    expect((await listFolders(db, user)).some((folder) => folder.name === "Ideaguru")).toBe(false);
  });

  it("reuses a project folder that already exists on the next run", async () => {
    const user = "user_reuse";
    await say(user, "First idea for project Nordlys.");
    await runOrganize({ db, ai: createFakeProvider() }, user);
    await say(user, "Second idea for project Nordlys.");
    await runOrganize({ db, ai: createFakeProvider() }, user);
    const nordlys = (await listFolders(db, user)).filter((folder) => folder.name === "Nordlys");
    expect(nordlys).toHaveLength(1);
    expect(await listEntries(db, user, { folder: nordlys[0].id })).toHaveLength(2);
  });

  it("shows the AI the user's own filing choices and never real database ids", async () => {
    const user = "user_learn";
    await say(user, "Client pricing should go up ten percent.");
    await runOrganize({ db, ai: createFakeProvider() }, user);
    const [note] = await listEntries(db, user);
    const personal = (await listFolders(db, user)).find((folder) => folder.name === "Personal")!;
    await updateEntry(db, user, note.id, { folderId: personal.id });

    await say(user, "Another client pricing thought.");
    let seen: OrganizeInput | undefined;
    const spy: AiProvider = {
      ...createFakeProvider(),
      organize: async (input) => {
        seen = input;
        return createFakeProvider().organize(input);
      },
    };
    await runOrganize({ db, ai: spy }, user);

    expect(seen?.examples).toEqual([
      expect.objectContaining({ title: note.title, folderPath: "Personal" }),
    ]);
    expect(seen?.folders.every((folder) => /^f\d+$/.test(folder.id))).toBe(true);
    expect(seen?.notes.every((item) => /^n\d+$/.test(item.id))).toBe(true);
  });

  it("puts a note in General when the AI answers with a folder that does not exist", async () => {
    const user = "user_confused";
    await say(user, "A plain thought.");
    const confused: AiProvider = {
      ...createFakeProvider(),
      organize: async (input) => ({
        assignments: input.notes.map((note) => ({ noteId: note.id, folderId: "f999", newFolder: null })),
      }),
    };
    await runOrganize({ db, ai: confused }, user);
    expect(Object.values(await pathsOf(user))).toEqual(["General"]);
  });

  it("handles a large inbox in batches and keeps new folders consistent across them", async () => {
    const user = "user_many";
    for (let index = 0; index < 35; index++) await say(user, `Idea number ${index} for project Atlas.`);
    const result = await runOrganize({ db, ai: createFakeProvider() }, user);
    expect(result?.filed).toBe(35);
    const atlas = (await listFolders(db, user)).filter((folder) => folder.name === "Atlas");
    expect(atlas).toHaveLength(1);
    expect(await listEntries(db, user, { folder: atlas[0].id })).toHaveLength(35);
  });
});

async function ask(userId: string, question: string, known: { n: number; entryId: string }[] = []) {
  const stream = streamChat(
    { db, ai: createFakeProvider() },
    userId,
    [{ role: "user", content: question }],
    "UTC",
    known,
  );
  const text = await new Response(stream).text();
  const events = text.trim().split("\n").map((line) => JSON.parse(line) as ChatEvent);
  return {
    events,
    answer: events.filter((event) => event.type === "text").map((event) => (event as { delta: string }).delta).join(""),
    sources: events.flatMap((event) => (event.type === "sources" ? event.sources : [])),
  };
}

describe("chat", () => {
  it("answers from the user's notes and says which note it used", async () => {
    const user = "user_chat";
    await say(user, "The supplier agreed to deliver the oak panels on the ninth of March.");
    await say(user, "My family holiday should be in July this year.");

    const { answer, sources, events } = await ask(user, "When will the supplier deliver the oak panels?");
    expect(answer).toContain("ninth of March");
    expect(answer).toContain("[1]");
    const cited = await getEntry(db, user, sources.find((source) => source.n === 1)!.entryId);
    expect(cited?.body).toContain("oak panels");
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("keeps a note's number through a conversation and numbers new notes after it", async () => {
    const user = "user_chat_numbers";
    await say(user, "The supplier agreed to deliver the oak panels on the ninth of March.");
    await say(user, "My family holiday should be in July this year.");

    const first = await ask(user, "When will the supplier deliver the oak panels?");
    const panels = first.sources.find((source) => source.n === 1)!;
    // The follow-up starts from what the first answer cited, here under the number 4.
    const second = await ask(user, "When is the family holiday?", [{ n: 4, entryId: panels.entryId }]);
    expect(second.sources.find((source) => source.entryId === panels.entryId)?.n).toBe(4);
    const holiday = second.sources.find((source) => source.entryId !== panels.entryId)!;
    expect(holiday.n).toBe(5);
    expect(second.answer).toContain("[5]");
  });

  it("never draws on another user's notes", async () => {
    await say("user_chat_a", "The secret launch code name is Bluebird.");
    const { answer, sources } = await ask("user_chat_b", "What is the secret launch code name?");
    expect(answer).not.toContain("Bluebird");
    expect(sources).toHaveLength(0);
    // Naming the other person's note by its id does not bring it in either.
    const [secret] = await listEntries(db, "user_chat_a");
    const named = await ask("user_chat_b", "What is the secret launch code name?", [{ n: 1, entryId: secret.id }]);
    expect(named.answer).not.toContain("Bluebird");
    expect(named.sources).toHaveLength(0);
  });

  it("ends cleanly with a message when the AI fails mid-answer", async () => {
    const broken: AiProvider = {
      ...createFakeProvider(),
      chat: async function* () {
        throw new Error("upstream down");
      },
    };
    const stream = streamChat({ db, ai: broken }, "user_chat", [{ role: "user", content: "hello" }], "UTC");
    const events = (await new Response(stream).text()).trim().split("\n").map((line) => JSON.parse(line));
    expect(events.map((event) => event.type)).toEqual(["error", "done"]);
  });
});
