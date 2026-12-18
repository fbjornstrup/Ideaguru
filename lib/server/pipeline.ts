import type { Db } from "@/db/client";
import {
  claimRecordingForFinalize,
  claimSegments,
  closeAbandonedRecordings,
  completeSegment,
  ensureRecording,
  failRecording,
  failSegment,
  finalizeRecording,
  getSegment,
  listSegments,
  listUnfinishedRecordings,
  releaseRecordingClaim,
  saveSegment,
  type NewEntry,
} from "@/db/queries/recordings";
import { addAudioSeconds } from "@/db/queries/usage";
import { ENTRY_TYPES, type EntryType } from "@/db/schema";
import type { AiProvider, UnderstoodEntry } from "@/lib/ai/types";
import { segmentPath, type AudioStore } from "@/lib/storage";
import { isValidTimezone, localToUtc, toLocalString, weekdayIn } from "@/lib/time";
import { HttpError } from "./http";
import { MAX_SEGMENT_BYTES, billableSeconds, getUsageSummary } from "./limits";

export type PipelineDeps = { db: Db; ai: AiProvider; store: AudioStore };

const ALLOWED_MIME = ["audio/webm", "audio/mp4", "audio/ogg", "audio/wav", "audio/mpeg", "audio/aac", "audio/x-m4a"];
const MAX_SEGMENTS_PER_RECORDING = 600;
/** After this many failed tries, save the plain transcript instead of losing it. */
const UNDERSTAND_ATTEMPTS_BEFORE_FALLBACK = 3;
const MAX_ENTRIES_PER_RECORDING = 6;
const MAX_CHUNKS_PER_ENTRY = 60;
const MISSING_PART = "[part of this recording could not be transcribed]";

export type SegmentUpload = {
  recordingId: string;
  idx: number;
  data: ArrayBuffer;
  mime: string;
  durationMs: number;
  startedAt: Date;
  timezone: string;
};

/** Accepts one piece of audio from the device. Safe to call twice with the same piece. */
export async function ingestSegment(deps: PipelineDeps, userId: string, input: SegmentUpload) {
  const mime = input.mime.split(";")[0].trim().toLowerCase();
  if (!ALLOWED_MIME.includes(mime)) throw new HttpError(415, "bad_audio", "Unsupported audio format.");
  if (input.data.byteLength === 0) throw new HttpError(400, "bad_audio", "Empty audio.");
  if (input.data.byteLength > MAX_SEGMENT_BYTES) {
    throw new HttpError(413, "too_large", "This piece of audio is too large.");
  }
  if (!Number.isInteger(input.idx) || input.idx < 0 || input.idx >= MAX_SEGMENTS_PER_RECORDING) {
    throw new HttpError(400, "bad_request", "Invalid segment number.");
  }
  if (Number.isNaN(input.startedAt.getTime())) throw new HttpError(400, "bad_request", "Invalid start time.");

  const existing = await getSegment(deps.db, userId, input.recordingId, input.idx);
  if (existing) return { created: false };

  const usage = await getUsageSummary(deps.db, userId);
  if (usage.blocked) {
    throw new HttpError(429, "quota", "The monthly recording limit has been reached.");
  }

  const timezone = isValidTimezone(input.timezone) ? input.timezone : "UTC";
  const recording = await ensureRecording(deps.db, userId, {
    id: input.recordingId,
    startedAt: input.startedAt,
    timezone,
  });
  if (!recording) throw new HttpError(404, "gone", "Recording not found.");
  if (recording.status !== "receiving") {
    throw new HttpError(409, "closed", "This recording is already finished.");
  }

  const storagePath = segmentPath(userId, input.recordingId, input.idx, mime);
  await deps.store.put(storagePath, input.data, mime);
  const { created } = await saveSegment(deps.db, userId, {
    recordingId: input.recordingId,
    idx: input.idx,
    storagePath,
    mime,
    bytes: input.data.byteLength,
    durationMs: Math.max(0, Math.round(input.durationMs)),
  });
  if (created) {
    await addAudioSeconds(deps.db, userId, billableSeconds(input.durationMs, input.data.byteLength));
  }
  return { created };
}

async function inBatches<T>(items: T[], size: number, work: (item: T) => Promise<void>) {
  for (let index = 0; index < items.length; index += size) {
    await Promise.all(items.slice(index, index + size).map(work));
  }
}

/** Transcribes every piece of a recording that has not been done yet. */
export async function transcribePending(deps: PipelineDeps, userId: string, recordingId: string) {
  const claimed = await claimSegments(deps.db, userId, recordingId);
  if (claimed.length === 0) return 0;
  const known = await listSegments(deps.db, userId, recordingId);
  const previousTranscript = (idx: number) =>
    known.find((segment) => segment.idx === idx - 1)?.transcript ?? undefined;

  await inBatches(claimed, 3, async (segment) => {
    try {
      const audio = await deps.store.get(segment.storagePath);
      if (!audio) throw new Error("Audio file is missing from storage.");
      const extension = segment.storagePath.split(".").pop() ?? "webm";
      const text = await deps.ai.transcribe({
        data: audio.data,
        mime: segment.mime,
        filename: `part-${segment.idx}.${extension}`,
        previousText: previousTranscript(segment.idx),
      });
      await completeSegment(deps.db, userId, segment.id, text);
    } catch (error) {
      console.error("[pipeline] transcription failed", segment.id, error);
      await failSegment(deps.db, userId, segment.id, error instanceof Error ? error.message : String(error));
    }
  });
  return claimed.length;
}

/** Splits long text into overlapping pieces for meaning-based search. */
export function chunkText(text: string, size = 1200, overlap = 150): string[] {
  const clean = text.replace(/\s+\n/g, "\n").trim();
  if (clean.length <= size) return clean ? [clean] : [];
  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(start + size, clean.length);
    if (end < clean.length) {
      // Prefer to cut at the end of a sentence or line.
      const window = clean.slice(start, end);
      const cut = Math.max(window.lastIndexOf(". "), window.lastIndexOf("\n"), window.lastIndexOf("? "));
      if (cut > size * 0.5) end = start + cut + 1;
    }
    chunks.push(clean.slice(start, end).trim());
    if (end >= clean.length) break;
    start = end - overlap;
  }
  return chunks.filter(Boolean);
}

function clip(text: string, max: number) {
  return text.trim().slice(0, max);
}

function isEntryType(value: string): value is EntryType {
  return (ENTRY_TYPES as readonly string[]).includes(value);
}

/** The plain note we save when the AI cannot structure a recording. */
function fallbackEntry(transcript: string): UnderstoodEntry {
  const words = transcript.split(/\s+/).slice(0, 7).join(" ");
  return {
    type: "note",
    title: words || "Voice note",
    summary: clip(transcript, 200),
    body: transcript,
    keyPoints: [],
    actionItems: [],
    topicHint: null,
    reminders: [],
  };
}

async function buildEntries(
  deps: PipelineDeps,
  understood: UnderstoodEntry[],
  transcript: string,
  timezone: string,
  allowWithoutSearch: boolean,
): Promise<NewEntry[]> {
  const cleaned = understood.slice(0, MAX_ENTRIES_PER_RECORDING).map((entry) => ({
    type: isEntryType(entry.type) ? entry.type : ("note" as const),
    title: clip(entry.title, 200) || "Voice note",
    summary: clip(entry.summary, 600),
    body: entry.body.trim() || transcript,
    keyPoints: entry.keyPoints.map((point) => clip(point, 400)).filter(Boolean).slice(0, 8),
    actionItems: entry.actionItems
      .map((item) => ({ text: clip(item.text, 400), owner: item.owner ? clip(item.owner, 80) : null }))
      .filter((item) => item.text)
      .slice(0, 30),
    topicHint: entry.topicHint ? clip(entry.topicHint, 80) : null,
    reminders: entry.reminders
      .map((reminder) => {
        const due = reminder.due ? localToUtc(reminder.due, timezone) : null;
        return { text: clip(reminder.text, 300), dueAt: due?.date ?? null, hasTime: due?.hasTime ?? false };
      })
      .filter((reminder) => reminder.text)
      .slice(0, 20),
  }));

  // Text to search over: the structured note, plus the original words when the
  // whole recording became a single note (so small details stay findable).
  const texts: { entryIndex: number; content: string }[] = [];
  cleaned.forEach((entry, entryIndex) => {
    const todo = [
      ...entry.actionItems.map((item) => `- ${item.text}${item.owner ? ` (${item.owner})` : ""}`),
      ...entry.reminders.map((reminder) => `- ${reminder.text}`),
    ];
    const parts = chunkText(
      `${entry.title}\n${entry.summary}\n\n${entry.body}${todo.length ? `\n\nTo do:\n${todo.join("\n")}` : ""}`,
    );
    if (cleaned.length === 1 && transcript.length > entry.body.length * 1.3) {
      parts.push(...chunkText(transcript).map((chunk) => `${entry.title} (original words)\n${chunk}`));
    }
    for (const content of parts.slice(0, MAX_CHUNKS_PER_ENTRY)) texts.push({ entryIndex, content });
  });

  let embeddings: number[][] = [];
  try {
    embeddings = await deps.ai.embed(texts.map((item) => item.content));
  } catch (error) {
    if (!allowWithoutSearch) throw error;
    console.error("[pipeline] embedding failed, saving without search text", error);
  }

  return cleaned.map((entry, entryIndex) => ({
    ...entry,
    chunks: texts
      .map((item, index) => ({ ...item, embedding: embeddings[index] }))
      .filter((item) => item.entryIndex === entryIndex && item.embedding)
      .map((item) => ({ content: item.content, embedding: item.embedding })),
  }));
}

export type FinalizeResult = "ready" | "waiting" | "empty";

/** Turns a fully transcribed recording into notes. Does nothing if it is not ready yet. */
export async function finalizeIfReady(
  deps: PipelineDeps,
  userId: string,
  recordingId: string,
): Promise<FinalizeResult> {
  const claim = await claimRecordingForFinalize(deps.db, userId, recordingId);
  if (!claim) return "waiting";
  const { recording, segments } = claim;

  const transcript = segments
    .map((segment) => (segment.status === "transcribed" ? (segment.transcript ?? "") : MISSING_PART))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const spoken = transcript.replaceAll(MISSING_PART, "").replace(/[^\p{L}\p{N}]/gu, "");
  if (spoken.length < 2) {
    const reason = segments.some((segment) => segment.status === "failed")
      ? "This recording could not be transcribed."
      : "Nothing was heard in this recording.";
    await failRecording(deps.db, userId, recordingId, reason);
    return "empty";
  }

  const lastTry = recording.attempts >= UNDERSTAND_ATTEMPTS_BEFORE_FALLBACK;
  try {
    let understood: UnderstoodEntry[];
    let language: string | null = null;
    try {
      const result = await deps.ai.understand({
        transcript,
        recordedAtLocal: toLocalString(recording.startedAt, recording.timezone),
        weekday: weekdayIn(recording.startedAt, recording.timezone),
        timezone: recording.timezone,
        durationSeconds: recording.durationMs / 1000,
      });
      understood = result.entries;
      language = result.language;
    } catch (error) {
      if (!lastTry) throw error;
      console.error("[pipeline] understanding failed, saving plain transcript", error);
      understood = [fallbackEntry(transcript)];
    }
    if (understood.length === 0) {
      await failRecording(deps.db, userId, recordingId, "Nothing was heard in this recording.");
      return "empty";
    }
    const entries = await buildEntries(deps, understood, transcript, recording.timezone, lastTry);
    await finalizeRecording(deps.db, userId, recordingId, {
      transcript,
      language,
      occurredAt: recording.startedAt,
      entries,
    });
    return "ready";
  } catch (error) {
    console.error("[pipeline] finalize failed", recordingId, error);
    await releaseRecordingClaim(deps.db, userId, recordingId);
    throw error;
  }
}

/** Moves one recording as far forward as it can go right now. */
export async function processRecording(deps: PipelineDeps, userId: string, recordingId: string) {
  await transcribePending(deps, userId, recordingId);
  return finalizeIfReady(deps, userId, recordingId);
}

/** Picks up everything that got stuck: used when the app opens and by the daily sweep. */
export async function processPending(deps: PipelineDeps, userId: string) {
  await closeAbandonedRecordings(deps.db, userId);
  const unfinished = await listUnfinishedRecordings(deps.db, userId);
  let ready = 0;
  for (const recording of unfinished) {
    if (recording.status === "failed") continue;
    try {
      if ((await processRecording(deps, userId, recording.id)) === "ready") ready += 1;
    } catch {
      // Already logged; the next sweep tries again.
    }
  }
  return { checked: unfinished.length, ready };
}
