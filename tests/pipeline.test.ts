import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { getEntry, listEntries, searchEntries } from "@/db/queries/entries";
import { getRecording, markRecordingEnded } from "@/db/queries/recordings";
import { listReminders } from "@/db/queries/reminders";
import { addAudioSeconds, getUserAudioSeconds } from "@/db/queries/usage";
import { createFakeProvider, fakeEmbed } from "@/lib/ai/fake";
import type { AiProvider } from "@/lib/ai/types";
import { HttpError } from "@/lib/server/http";
import { defaultUserSecondsLimit } from "@/lib/server/limits";
import {
  chunkText,
  ingestSegment,
  processPending,
  processRecording,
  type PipelineDeps,
} from "@/lib/server/pipeline";
import { localStore } from "@/lib/storage";
import { localToUtc, toLocalString, weekdayIn } from "@/lib/time";
import { createTestDb } from "./helpers/db";

let db: Db;
const store = localStore(mkdtempSync(path.join(tmpdir(), "ideaguru-audio-")));

beforeAll(async () => {
  db = await createTestDb();
});

const audio = (size = 2000) => new Uint8Array(size).fill(7).buffer;

/** An AI stand-in that "hears" the given text: part N of a recording says parts[N]. */
function aiHearing(parts: string[], overrides: Partial<AiProvider> = {}): AiProvider {
  return {
    ...createFakeProvider(),
    transcribe: async (input) => {
      const idx = Number(/part-(\d+)\./.exec(input.filename)?.[1] ?? 0);
      return parts[idx] ?? "";
    },
    ...overrides,
  };
}

// Friday 18 December 2026, 14:00 in Copenhagen.
const RECORDED_AT = new Date("2026-12-18T13:00:00Z");

async function record(deps: PipelineDeps, userId: string, segmentCount = 1) {
  const recordingId = randomUUID();
  for (let idx = 0; idx < segmentCount; idx++) {
    await ingestSegment(deps, userId, {
      recordingId,
      idx,
      data: audio(),
      mime: "audio/webm;codecs=opus",
      durationMs: 30_000,
      startedAt: RECORDED_AT,
      timezone: "Europe/Copenhagen",
    });
  }
  await markRecordingEnded(deps.db, userId, recordingId, {
    expectedSegments: segmentCount,
    durationMs: segmentCount * 30_000,
  });
  return recordingId;
}

describe("time helpers", () => {
  it("converts local wall-clock time to the real instant, summer and winter", () => {
    expect(localToUtc("2026-12-19T15:00", "Europe/Copenhagen")?.date.toISOString()).toBe(
      "2026-12-19T14:00:00.000Z",
    );
    expect(localToUtc("2026-07-01T15:00", "Europe/Copenhagen")?.date.toISOString()).toBe(
      "2026-07-01T13:00:00.000Z",
    );
    expect(localToUtc("2026-12-19T09:30", "America/Los_Angeles")?.date.toISOString()).toBe(
      "2026-12-19T17:30:00.000Z",
    );
  });

  it("treats a day without a time as 09:00 that day", () => {
    const result = localToUtc("2026-12-21", "Europe/Copenhagen");
    expect(result?.hasTime).toBe(false);
    expect(result?.date.toISOString()).toBe("2026-12-21T08:00:00.000Z");
  });

  it("rejects nonsense", () => {
    expect(localToUtc("next week sometime", "UTC")).toBeNull();
  });

  it("shows the recording time on the user's own clock", () => {
    expect(toLocalString(RECORDED_AT, "Europe/Copenhagen")).toBe("2026-12-18T14:00");
    expect(weekdayIn(RECORDED_AT, "Europe/Copenhagen")).toBe("Friday");
    // Late evening in Los Angeles is already the next day in UTC.
    expect(toLocalString(new Date("2026-12-19T05:30:00Z"), "America/Los_Angeles")).toBe("2026-12-18T21:30");
  });
});

describe("from audio to notes", () => {
  it("turns a recording into a titled, typed, searchable note", async () => {
    const user = "user_flow";
    const deps = {
      db,
      store,
      ai: aiHearing(["I have an idea for project Ideaguru. What if the button glowed while recording."]),
    };
    const recordingId = await record(deps, user);

    expect(await processRecording(deps, user, recordingId)).toBe("ready");

    const [note] = await listEntries(db, user);
    expect(note.type).toBe("idea");
    expect(note.title.length).toBeGreaterThan(3);
    expect(note.folderId).toBeNull(); // waits in the inbox until organised
    const full = await getEntry(db, user, note.id);
    expect(full?.topicHint).toBe("Ideaguru");
    expect(full?.recording?.transcript).toContain("button glowed");

    const hits = await searchEntries(db, user, fakeEmbed("glowed button recording"), 3);
    expect(hits[0].entryId).toBe(note.id);
  });

  it("splits one recording into separate notes and pulls out reminders with dates", async () => {
    const user = "user_split";
    const deps = {
      db,
      store,
      ai: aiHearing([
        "Remind me to call the bank tomorrow at 3pm. Separately, the client meeting went well and we agreed on pricing.",
      ]),
    };
    const recordingId = await record(deps, user);
    await processRecording(deps, user, recordingId);

    const notes = await listEntries(db, user);
    expect(notes.map((note) => note.type).sort()).toEqual(["meeting", "task"]);

    const { open } = await listReminders(db, user);
    expect(open).toHaveLength(1);
    expect(open[0].text).toBe("Call the bank");
    // Recorded Friday 14:00 Copenhagen, so "tomorrow at 3pm" is Saturday 15:00 there = 14:00 UTC.
    expect(open[0].dueAt?.toISOString()).toBe("2026-12-19T14:00:00.000Z");
    expect(open[0].hasTime).toBe(true);
  });

  it("stitches a long recording together in order", async () => {
    const user = "user_long";
    const deps = { db, store, ai: aiHearing(["First part of the meeting.", "Second part.", "Third part."]) };
    const recordingId = await record(deps, user, 3);
    // Run the processing twice at once, as two overlapping requests would.
    const results = await Promise.all([
      processRecording(deps, user, recordingId),
      processRecording(deps, user, recordingId),
    ]);
    expect(results).toContain("ready");

    const recording = await getRecording(db, user, recordingId);
    expect(recording?.transcript).toMatch(/First part.*Second part.*Third part/);
    // Still exactly one note, not one per request.
    expect(await listEntries(db, user)).toHaveLength(1);
  });

  it("does nothing until the device says the recording is complete", async () => {
    const user = "user_waiting";
    const deps = { db, store, ai: aiHearing(["Some words."]) };
    const recordingId = randomUUID();
    await ingestSegment(deps, user, {
      recordingId,
      idx: 0,
      data: audio(),
      mime: "audio/mp4",
      durationMs: 5000,
      startedAt: RECORDED_AT,
      timezone: "UTC",
    });
    expect(await processRecording(deps, user, recordingId)).toBe("waiting");
    expect(await listEntries(db, user)).toHaveLength(0);

    await markRecordingEnded(db, user, recordingId, { expectedSegments: 1, durationMs: 5000 });
    expect(await processRecording(deps, user, recordingId)).toBe("ready");
  });

  it("marks silence as empty instead of inventing a note", async () => {
    const user = "user_silence";
    const deps = { db, store, ai: aiHearing([" ... "]) };
    const recordingId = await record(deps, user);
    expect(await processRecording(deps, user, recordingId)).toBe("empty");
    expect(await listEntries(db, user)).toHaveLength(0);
    expect((await getRecording(db, user, recordingId))?.status).toBe("failed");
  });

  it("recovers when transcription fails the first time", async () => {
    const user = "user_retry";
    let calls = 0;
    const deps = {
      db,
      store,
      ai: aiHearing([], {
        transcribe: async () => {
          calls += 1;
          if (calls === 1) throw new Error("temporary outage");
          return "It worked the second time.";
        },
      }),
    };
    const recordingId = await record(deps, user);
    expect(await processRecording(deps, user, recordingId)).toBe("waiting");
    expect(await processRecording(deps, user, recordingId)).toBe("ready");
  });

  it("keeps the transcript as a plain note when the AI cannot structure it", async () => {
    const user = "user_fallback";
    const deps = {
      db,
      store,
      ai: aiHearing(["These words must never be lost."], {
        understand: async () => {
          throw new Error("model unavailable");
        },
      }),
    };
    const recordingId = await record(deps, user);
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(processRecording(deps, user, recordingId)).rejects.toThrow("model unavailable");
    }
    // Third try gives up on structuring and saves what was said.
    expect(await processRecording(deps, user, recordingId)).toBe("ready");
    const [note] = await listEntries(db, user);
    expect((await getEntry(db, user, note.id))?.body).toBe("These words must never be lost.");
  });

  it("picks up stuck recordings when the app opens", async () => {
    const user = "user_sweep";
    const deps = { db, store, ai: aiHearing(["Left over from yesterday."]) };
    await record(deps, user);
    const result = await processPending(deps, user);
    expect(result.ready).toBe(1);
    expect(await listEntries(db, user)).toHaveLength(1);
  });
});

describe("uploads", () => {
  const deps = () => ({ db, store, ai: aiHearing([]) });
  const upload = (userId: string, overrides: Partial<Parameters<typeof ingestSegment>[2]> = {}) =>
    ingestSegment(deps(), userId, {
      recordingId: randomUUID(),
      idx: 0,
      data: audio(),
      mime: "audio/webm",
      durationMs: 60_000,
      startedAt: RECORDED_AT,
      timezone: "UTC",
      ...overrides,
    });

  it("charges recorded time once, even when the same piece is sent twice", async () => {
    const user = "user_charge";
    const recordingId = randomUUID();
    expect((await upload(user, { recordingId })).created).toBe(true);
    expect((await upload(user, { recordingId })).created).toBe(false);
    expect(await getUserAudioSeconds(db, user)).toBe(60);
  });

  it("refuses new audio once the monthly allowance is used up", async () => {
    const user = "user_limit";
    await addAudioSeconds(db, user, defaultUserSecondsLimit());
    await expect(upload(user)).rejects.toMatchObject({ status: 429, code: "quota" });
  });

  it("refuses audio for another user's recording", async () => {
    const recordingId = randomUUID();
    await upload("user_owner", { recordingId });
    await expect(upload("user_intruder", { recordingId, idx: 1 })).rejects.toMatchObject({ status: 404 });
  });

  it("refuses files that are not audio, are empty, or are too big", async () => {
    await expect(upload("user_bad", { mime: "text/html" })).rejects.toBeInstanceOf(HttpError);
    await expect(upload("user_bad", { data: new ArrayBuffer(0) })).rejects.toMatchObject({ status: 400 });
    await expect(upload("user_bad", { data: audio(5 * 1024 * 1024) })).rejects.toMatchObject({ status: 413 });
  });

  it("refuses audio for a recording that is already finished", async () => {
    const user = "user_closed";
    const recordingId = randomUUID();
    await upload(user, { recordingId });
    await markRecordingEnded(db, user, recordingId, { expectedSegments: 1, durationMs: 1000 });
    await expect(upload(user, { recordingId, idx: 1 })).rejects.toMatchObject({ status: 409 });
  });
});

describe("chunkText", () => {
  it("keeps short text whole and splits long text with overlap", () => {
    expect(chunkText("Short note.")).toEqual(["Short note."]);
    const long = Array.from({ length: 80 }, (_, index) => `Sentence number ${index} has some words in it.`).join(" ");
    const chunks = chunkText(long, 500, 80);
    expect(chunks.length).toBeGreaterThan(4);
    expect(chunks.every((chunk) => chunk.length <= 500)).toBe(true);
    expect(chunks.join(" ")).toContain("Sentence number 79");
  });
});
