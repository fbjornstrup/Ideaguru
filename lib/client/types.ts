/** Shapes of what the server sends to the screens. */
export type EntryType = "idea" | "meeting" | "task" | "book" | "business" | "personal" | "note";

export type EntryListItem = {
  id: string;
  type: EntryType;
  title: string;
  summary: string;
  folderId: string | null;
  occurredAt: string;
};

export type Reminder = {
  id: string;
  text: string;
  dueAt: string | null;
  hasTime: boolean;
  doneAt: string | null;
  entryId: string | null;
  entryTitle?: string | null;
};

export type EntryDetail = EntryListItem & {
  body: string;
  keyPoints: string[];
  actionItems: { text: string; owner?: string | null }[];
  reminders: Reminder[];
  recording: {
    id: string;
    transcript: string | null;
    durationMs: number;
    segmentCount: number;
    parts: { idx: number; durationMs: number }[];
  } | null;
};

export type Folder = { id: string; name: string; parentId: string | null; path: string; count: number };

export type FoldersResponse = { inboxCount: number; folders: Folder[] };

export type PendingRecording = {
  id: string;
  status: "receiving" | "ended" | "failed";
  startedAt: string;
  durationMs: number;
  error: string | null;
};

export type OrganizeRun = { id: string; summary: string; filed: number; undone: boolean; createdAt: string; recent: boolean };
