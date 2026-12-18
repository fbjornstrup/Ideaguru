import { EMBEDDING_DIMENSIONS, type EntryType } from "@/db/schema";
import type { AiProvider, ChatEvent, OrganizeOutput, UnderstoodEntry } from "./types";

/**
 * A stand-in for the AI, used only in local development and automated tests so
 * they run offline, for free, and give the same answer every time. It follows
 * simple keyword rules; it is not meant to be clever.
 */

type GlobalWithQueue = typeof globalThis & { __ideaguruFakeTranscripts?: string[] };
const globalWithQueue = globalThis as GlobalWithQueue;

/** Tests line up what the next recordings "said". */
export function queueFakeTranscript(text: string) {
  (globalWithQueue.__ideaguruFakeTranscripts ??= []).push(text);
}

export function clearFakeTranscripts() {
  globalWithQueue.__ideaguruFakeTranscripts = [];
}

export const DEFAULT_FAKE_TRANSCRIPT = "This is a short voice note recorded with the test microphone.";

const TYPE_RULES: [EntryType, RegExp][] = [
  ["task", /\b(remind me|don't forget|do not forget|remember to|to-?do)\b/i],
  ["meeting", /\b(meeting|we agreed|we decided|attendees|minutes)\b/i],
  ["book", /\b(book|chapter|author|podcast|reading)\b/i],
  ["idea", /\b(idea|what if|we could build|concept)\b/i],
  ["business", /\b(client|revenue|pricing|invoice|strategy|sales)\b/i],
  ["personal", /\b(family|kids|health|feeling|birthday|holiday)\b/i],
];

function classify(text: string): EntryType {
  for (const [type, pattern] of TYPE_RULES) if (pattern.test(text)) return type;
  return "note";
}

function titleOf(text: string) {
  const words = text.replace(/[.!?][\s\S]*$/, "").trim().split(/\s+/).slice(0, 7).join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1) || "Untitled note";
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function addDays(localDate: string, days: number) {
  const date = new Date(`${localDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Understands "tomorrow", a weekday name, and "at 3pm" / "at 15:30". */
function dueFrom(text: string, recordedAtLocal: string, weekday: string): string | null {
  const today = recordedAtLocal.slice(0, 10);
  let day: string | null = null;
  if (/\btomorrow\b/i.test(text)) day = addDays(today, 1);
  else if (/\btoday\b/i.test(text)) day = today;
  else {
    const named = WEEKDAYS.findIndex((name) => new RegExp(`\\b${name}\\b`, "i").test(text));
    if (named >= 0) {
      const current = WEEKDAYS.indexOf(weekday.toLowerCase());
      const ahead = (named - current + 7) % 7 || 7;
      day = addDays(today, ahead);
    }
  }
  const time = /\bat (\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(text);
  if (!time) return day;
  let hour = Number(time[1]);
  if (time[3]?.toLowerCase() === "pm" && hour < 12) hour += 12;
  if (time[3]?.toLowerCase() === "am" && hour === 12) hour = 0;
  const clock = `${String(hour).padStart(2, "0")}:${time[2] ?? "00"}`;
  return `${day ?? today}T${clock}`;
}

function understandOne(text: string, recordedAtLocal: string, weekday: string): UnderstoodEntry {
  const reminders: UnderstoodEntry["reminders"] = [];
  const pattern = /\b(?:remind me to|don't forget to|remember to)\s+([^.!?]+)/gi;
  for (const match of text.matchAll(pattern)) {
    const phrase = match[1].trim();
    const cleaned = phrase
      .replace(/\b(tomorrow|today|on (?:sun|mon|tues|wednes|thurs|fri|satur)day)\b/gi, "")
      .replace(/\bat \d{1,2}(?::\d{2})?\s*(?:am|pm)?\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    reminders.push({
      text: cleaned.charAt(0).toUpperCase() + cleaned.slice(1),
      due: dueFrom(phrase, recordedAtLocal, weekday),
    });
  }
  const project = /\bproject (?:called |named )?([A-Z][\w-]+)/.exec(text);
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  return {
    type: classify(text),
    title: titleOf(text),
    summary: sentences.slice(0, 2).join(" "),
    body: text,
    keyPoints: sentences.slice(0, 3),
    actionItems: [],
    topicHint: project ? project[1] : null,
    reminders,
  };
}

function hashWord(word: string) {
  let hash = 2166136261;
  for (let index = 0; index < word.length; index++) {
    hash ^= word.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

/** Texts that share words end up close together. Good enough to test search. */
export function fakeEmbed(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const words = text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  for (const word of words) vector[hashWord(word) % EMBEDDING_DIMENSIONS] += 1;
  const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  // A tiny constant keeps the vector non-zero for empty text.
  return vector.map((value, index) => (index === 0 ? value / length + 1e-6 : value / length));
}

const TYPE_TO_FOLDER: Record<EntryType, string> = {
  idea: "General",
  meeting: "Business",
  task: "General",
  book: "Books and learning",
  business: "Business",
  personal: "Personal",
  note: "General",
};

export function createFakeProvider(): AiProvider {
  return {
    async transcribe() {
      return globalWithQueue.__ideaguruFakeTranscripts?.shift() ?? DEFAULT_FAKE_TRANSCRIPT;
    },

    async understand(input) {
      const text = input.transcript.trim();
      if (text.replace(/[^\p{L}]/gu, "").length < 3) return { language: null, entries: [] };
      // "Separately," marks a change of subject in test transcripts.
      const parts = text.split(/\bSeparately,\s*/i).map((part) => part.trim()).filter(Boolean);
      return {
        language: "en",
        entries: parts.map((part) => understandOne(part, input.recordedAtLocal, input.weekday)),
      };
    },

    async embed(texts) {
      return texts.map(fakeEmbed);
    },

    async organize(input): Promise<OrganizeOutput> {
      const top = (name: string) => input.folders.find((folder) => folder.path === name);
      const assignments: OrganizeOutput["assignments"] = input.notes.map((note) => {
        if (note.topicHint) {
          const projects = top("Projects");
          const existing = input.folders.find(
            (folder) => folder.path.toLowerCase() === `projects › ${note.topicHint!.toLowerCase()}`,
          );
          if (existing) return { noteId: note.id, folderId: existing.id, newFolder: null };
          return {
            noteId: note.id,
            folderId: null,
            newFolder: { name: note.topicHint, parentId: projects?.id ?? null, description: "" },
          };
        }
        const folder = top(TYPE_TO_FOLDER[note.type]) ?? input.folders[0];
        return { noteId: note.id, folderId: folder?.id ?? null, newFolder: null };
      });
      return { assignments };
    },

    async *chat(input): AsyncIterable<ChatEvent> {
      const question = [...input.messages].reverse().find((message) => message.role === "user");
      const results = question ? await input.search(question.content) : [];
      if (results.length === 0) {
        yield { type: "text", delta: "I could not find anything about that in your notes." };
      } else {
        yield {
          type: "sources",
          sources: results.map((result) => ({ n: result.n, entryId: result.entryId, title: result.title })),
        };
        const best = results[0];
        for (const piece of ["From your notes: ", best.content.slice(0, 300), ` [${best.n}]`]) {
          yield { type: "text", delta: piece };
        }
      }
      yield { type: "done" };
    },
  };
}
