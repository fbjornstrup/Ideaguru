import type { EntryType } from "@/db/schema";

export type UnderstoodEntry = {
  type: EntryType;
  title: string;
  summary: string;
  body: string;
  keyPoints: string[];
  actionItems: { text: string; owner: string | null }[];
  /** The project, client, book or topic this belongs to, when one was named. */
  topicHint: string | null;
  /** `due` is local wall-clock time: "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM", or null. */
  reminders: { text: string; due: string | null }[];
};

export type Understanding = {
  language: string | null;
  entries: UnderstoodEntry[];
};

export type UnderstandInput = {
  transcript: string;
  /** When the recording was made, on the user's own clock: "YYYY-MM-DDTHH:MM". */
  recordedAtLocal: string;
  weekday: string;
  timezone: string;
  durationSeconds: number;
};

export type OrganizeInput = {
  folders: { id: string; path: string; description: string; samples: string[] }[];
  notes: { id: string; type: EntryType; title: string; summary: string; topicHint: string | null }[];
  /** How the user has filed things by hand before. */
  examples: { title: string; type: EntryType; folderPath: string }[];
};

export type OrganizeOutput = {
  assignments: {
    noteId: string;
    /** An existing folder, or null when a new one should be created. */
    folderId: string | null;
    newFolder: { name: string; parentId: string | null; description: string } | null;
  }[];
};

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type ChatSource = { n: number; entryId: string; title: string };

export type ChatSearchResult = {
  n: number;
  entryId: string;
  title: string;
  type: string;
  date: string;
  content: string;
};

export type ChatEvent =
  | { type: "text"; delta: string }
  | { type: "sources"; sources: ChatSource[] }
  | { type: "error"; message: string }
  | { type: "done" };

export type ChatInput = {
  messages: ChatMessage[];
  /** Today's date and time on the user's clock, for "last week" style questions. */
  nowLocal: string;
  /** Searches the user's own notes. Results are numbered for citing. */
  search(query: string): Promise<ChatSearchResult[]>;
};

export type TranscribeInput = {
  data: ArrayBuffer;
  mime: string;
  filename: string;
  /** The end of the previous part of the same recording, for continuity. */
  previousText?: string;
};

/** Everything the app asks an AI to do. One real implementation, one for tests. */
export type AiProvider = {
  transcribe(input: TranscribeInput): Promise<string>;
  understand(input: UnderstandInput): Promise<Understanding>;
  embed(texts: string[]): Promise<number[][]>;
  organize(input: OrganizeInput): Promise<OrganizeOutput>;
  chat(input: ChatInput): AsyncIterable<ChatEvent>;
};
