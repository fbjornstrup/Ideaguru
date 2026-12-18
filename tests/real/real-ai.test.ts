import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import OpenAI from "openai";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { getEntry, listEntries } from "@/db/queries/entries";
import { ensureDefaultFolders, folderPaths, listFolders } from "@/db/queries/folders";
import { undoRun } from "@/db/queries/organize";
import { getRecording, markRecordingEnded } from "@/db/queries/recordings";
import { listReminders } from "@/db/queries/reminders";
import { createOpenAiProvider } from "@/lib/ai/openai";
import type { ChatEvent } from "@/lib/ai/types";
import { streamChat } from "@/lib/server/chat";
import { runOrganize } from "@/lib/server/organize";
import { ingestSegment, processRecording, type PipelineDeps } from "@/lib/server/pipeline";
import { localStore } from "@/lib/storage";
import { createTestDb } from "../helpers/db";

/**
 * The same chain the app runs, against the real OpenAI service: speech is
 * generated, sent through transcription, understanding, filing and chat, and
 * the results are checked. It costs a few cents per run, so it only runs when
 * asked for:
 *
 *   IDEAGURU_REAL_AI=1 OPENAI_API_KEY=... pnpm test tests/real
 */
const apiKey = process.env.OPENAI_API_KEY;
const enabled = process.env.IDEAGURU_REAL_AI === "1" && Boolean(apiKey);

const CACHE = path.join(process.cwd(), ".data", "real-ai");
const USER = "real-ai-user";
const TIMEZONE = "Europe/Copenhagen";
// Friday 18 December 2026, 14:00 in Copenhagen.
const RECORDED_AT = new Date("2026-12-18T13:00:00Z");

const SPEECH = {
  meeting:
    "Quick note after the supplier meeting. We agreed with Nordic Steel on a twelve percent discount if we commit to two years, and Maria will send the draft contract by Friday. Okay, completely different thing. Remind me to call Peter tomorrow at three p.m. about the summer house.",
  idea: "Idea for project Lighthouse. What if the weekly report wrote itself from the voice notes people already record? We could build a first version in two weeks and test it with the sales team.",
  danish:
    "Jeg har lige læst bogen Atomic Habits. Den vigtigste pointe er, at små vaner hver eneste dag giver store resultater over tid. Man skal gøre det let at starte og fejre de små sejre.",
  long: "This is a longer thought about how we run our Monday meetings. First, they start late almost every week, which costs the whole team about ten minutes. Second, nobody owns the agenda, so we drift between topics. My proposal is that we rotate a meeting owner each month, and that the owner sends three bullet points the Friday before.",
};

type Clip = { data: ArrayBuffer; mime: string; durationMs: number };

function durationMs(file: string) {
  const seconds = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  return Math.round(Number(seconds.toString().trim()) * 1000);
}

function load(file: string, mime: string, lengthMs?: number): Clip {
  const bytes = readFileSync(file);
  return {
    data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    mime,
    durationMs: lengthMs ?? durationMs(file),
  };
}

const ffmpeg = (args: string[]) => execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...args]);

/** What Chrome, Edge and Android record. */
function asWebm(wav: string, out: string, extra: string[] = []) {
  if (!existsSync(out)) ffmpeg(["-i", wav, ...extra, "-c:a", "libopus", "-b:a", "32k", "-ac", "1", out]);
  return load(out, "audio/webm;codecs=opus");
}

/** What iPhone and Safari record: AAC in a fragmented MP4 container. */
function asIphone(wav: string, out: string) {
  if (!existsSync(out)) {
    ffmpeg([
      "-i",
      wav,
      "-c:a",
      "aac",
      "-b:a",
      "64k",
      "-ac",
      "1",
      "-movflags",
      "+frag_keyframe+empty_moov+default_base_moof",
      out,
    ]);
  }
  return load(out, "audio/mp4", durationMs(wav));
}

describe.skipIf(!enabled)("the real OpenAI service", () => {
  let db: Db;
  let deps: PipelineDeps;
  const wav: Record<string, string> = {};
  const report: Record<string, unknown> = {};

  async function speak(name: keyof typeof SPEECH) {
    const file = path.join(CACHE, `${name}.wav`);
    if (!existsSync(file)) {
      const client = new OpenAI({ apiKey });
      const speech = await client.audio.speech.create({
        model: "gpt-4o-mini-tts",
        voice: "alloy",
        input: SPEECH[name],
        response_format: "wav",
      });
      writeFileSync(file, Buffer.from(await speech.arrayBuffer()));
    }
    wav[name] = file;
  }

  /** Sends a recording through the app's own pipeline and returns what came out. */
  async function record(clips: Clip[]) {
    const recordingId = randomUUID();
    for (const [idx, clip] of clips.entries()) {
      await ingestSegment(deps, USER, {
        recordingId,
        idx,
        data: clip.data,
        mime: clip.mime,
        durationMs: clip.durationMs,
        startedAt: RECORDED_AT,
        timezone: TIMEZONE,
      });
    }
    const total = clips.reduce((sum, clip) => sum + clip.durationMs, 0);
    await markRecordingEnded(db, USER, recordingId, { expectedSegments: clips.length, durationMs: total });
    await processRecording(deps, USER, recordingId);
    const recording = await getRecording(db, USER, recordingId);
    const all = await listEntries(db, USER, {});
    const entries = [];
    for (const item of all) {
      const entry = await getEntry(db, USER, item.id);
      if (entry?.recordingId === recordingId) entries.push(entry);
    }
    return { recording, entries };
  }

  async function ask(question: string) {
    const stream = streamChat(deps, USER, [{ role: "user", content: question }], TIMEZONE);
    const text = await new Response(stream).text();
    const events = text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as ChatEvent);
    return {
      answer: events.map((event) => (event.type === "text" ? event.delta : "")).join(""),
      sources: events.flatMap((event) => (event.type === "sources" ? event.sources : [])),
      errors: events.filter((event) => event.type === "error"),
    };
  }

  beforeAll(async () => {
    mkdirSync(CACHE, { recursive: true });
    db = await createTestDb();
    deps = {
      db,
      ai: createOpenAiProvider(apiKey!),
      store: localStore(mkdtempSync(path.join(tmpdir(), "ideaguru-real-"))),
    };
    await ensureDefaultFolders(db, USER);
    await Promise.all((Object.keys(SPEECH) as (keyof typeof SPEECH)[]).map(speak));
  }, 180_000);

  it("turns one recording about two things into a meeting note and a dated reminder", async () => {
    const { recording, entries } = await record([asWebm(wav.meeting, path.join(CACHE, "meeting.webm"))]);
    report.meeting = { transcript: recording?.transcript, entries };
    console.log("MEETING", JSON.stringify(report.meeting, null, 2));

    expect(recording?.status).toBe("ready");
    expect(recording?.transcript).toMatch(/Nordic Steel/i);
    expect(recording?.transcript).toMatch(/twelve percent|12\s?%|12 percent/i);
    expect(recording?.language).toBe("en");
    expect(entries.length).toBeGreaterThanOrEqual(2);
    const meeting = entries.find((entry) => /Nordic Steel/i.test(`${entry.title} ${entry.body}`));
    expect(meeting?.type).toBe("meeting");
    expect(`${meeting?.body} ${meeting?.summary}`).toMatch(/12\s?%|twelve percent|12 percent/i);
    expect(JSON.stringify(meeting?.actionItems)).toMatch(/Maria/);

    const { open } = await listReminders(db, USER);
    const call = open.find((reminder) => /Peter/i.test(reminder.text));
    expect(call, "a reminder to call Peter").toBeTruthy();
    // "Tomorrow at three p.m." said on Friday 18 December in Copenhagen.
    expect(call?.dueAt?.toISOString()).toBe("2026-12-19T14:00:00.000Z");
    expect(call?.hasTime).toBe(true);
  }, 240_000);

  it("understands audio in the format iPhones record", async () => {
    const { recording, entries } = await record([asIphone(wav.idea, path.join(CACHE, "idea.mp4"))]);
    report.iphone = { transcript: recording?.transcript, entries };
    console.log("IPHONE", JSON.stringify(report.iphone, null, 2));

    expect(recording?.status).toBe("ready");
    expect(recording?.transcript).toMatch(/Lighthouse/i);
    expect(entries).toHaveLength(1);
    expect(entries[0].type).toBe("idea");
    expect(entries[0].topicHint).toMatch(/Lighthouse/i);
    expect(entries[0].title.split(/\s+/).length).toBeLessThanOrEqual(8);
  }, 240_000);

  it("keeps Danish speech in Danish", async () => {
    const { recording, entries } = await record([asWebm(wav.danish, path.join(CACHE, "danish.webm"))]);
    report.danish = { transcript: recording?.transcript, entries };
    console.log("DANISH", JSON.stringify(report.danish, null, 2));

    expect(recording?.status).toBe("ready");
    expect(recording?.language).toBe("da");
    expect(recording?.transcript).toMatch(/vaner/i);
    expect(entries).toHaveLength(1);
    expect(entries[0].type).toBe("book");
    expect(`${entries[0].summary} ${entries[0].body}`).toMatch(/vaner/i);
    expect(entries[0].topicHint).toMatch(/Atomic Habits/i);
  }, 240_000);

  it("joins a recording sent in two parts into one note", async () => {
    const half = Math.round(durationMs(wav.long) / 2 / 1000);
    const first = asWebm(wav.long, path.join(CACHE, "long-0.webm"), ["-t", String(half)]);
    const second = asWebm(wav.long, path.join(CACHE, "long-1.webm"), ["-ss", String(half)]);
    const { recording, entries } = await record([first, second]);
    report.long = { transcript: recording?.transcript, entries };
    console.log("LONG", JSON.stringify(report.long, null, 2));

    expect(recording?.status).toBe("ready");
    expect(recording?.transcript).toMatch(/Monday meetings/i);
    expect(recording?.transcript).toMatch(/Friday before/i);
    expect(entries).toHaveLength(1);
  }, 240_000);

  it("hears nothing in silence and invents no note", async () => {
    const silent = path.join(CACHE, "silence.webm");
    if (!existsSync(silent)) {
      ffmpeg(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", "6", "-c:a", "libopus", "-b:a", "32k", silent]);
    }
    const { recording, entries } = await record([load(silent, "audio/webm;codecs=opus")]);
    report.silence = { transcript: recording?.transcript, status: recording?.status, error: recording?.error, entries };
    console.log("SILENCE", JSON.stringify(report.silence, null, 2));

    expect(entries).toHaveLength(0);
    expect(recording?.status).toBe("failed");
  }, 240_000);

  it("files the notes into sensible folders, and the run can be undone", async () => {
    const result = await runOrganize(deps, USER);
    const pathOf = folderPaths(await listFolders(db, USER));
    const filed = (await listEntries(db, USER, {})).map((entry) => ({
      title: entry.title,
      type: entry.type,
      folder: entry.folderId ? pathOf.get(entry.folderId) : "Inbox",
    }));
    report.organize = { result, filed };
    console.log("ORGANIZE", JSON.stringify(report.organize, null, 2));

    expect(result).toBeTruthy();
    expect(filed.every((entry) => entry.folder !== "Inbox")).toBe(true);
    const lighthouse = filed.find((entry) => /Lighthouse|weekly report/i.test(entry.title));
    expect(lighthouse?.folder).toMatch(/^Projects › .*Lighthouse/i);
    const book = filed.find((entry) => entry.type === "book");
    expect(book?.folder).toBe("Books and learning");
    const meeting = filed.find((entry) => entry.type === "meeting");
    expect(meeting?.folder).toMatch(/Business|Projects/);

    await undoRun(db, USER, result!.runId);
    const after = await listEntries(db, USER, { folder: "inbox" });
    expect(after).toHaveLength(filed.length);
    // File them again so the chat test sees a realistic state.
    await runOrganize(deps, USER);
  }, 300_000);

  it("answers from the notes, cites them, and admits when it does not know", async () => {
    const discount = await ask("What discount did we agree with Nordic Steel, and under what condition?");
    const unknown = await ask("What is my passport number?");
    const danish = await ask("Hvad lærte jeg af Atomic Habits?");
    report.chat = { discount, unknown, danish };
    console.log("CHAT", JSON.stringify(report.chat, null, 2));

    expect(discount.errors).toHaveLength(0);
    expect(discount.answer).toMatch(/12\s?%|twelve percent|12 percent/i);
    expect(discount.answer).toMatch(/two[- ]year|2[- ]year|two years/i);
    expect(discount.answer).toMatch(/\[\d+\]/);
    expect(discount.sources.some((source) => /Nordic Steel|supplier|discount/i.test(source.title))).toBe(true);

    expect(unknown.answer).not.toMatch(/\d{6,}/);
    expect(unknown.answer).toMatch(/not|n't|no /i);

    expect(danish.answer).toMatch(/vaner/i);
    expect(danish.answer).toMatch(/\[\d+\]/);

    writeFileSync(path.join(CACHE, "report.json"), JSON.stringify(report, null, 2));
  }, 300_000);
});
