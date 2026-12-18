"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { EntrySheet, ReminderRow } from "@/components/entry-sheet";
import { ChevronIcon, FolderIcon, SearchIcon, SettingsIcon, SparkIcon } from "@/components/icons";
import { ScreenHeader } from "@/components/screen-header";
import { ApiError, api } from "@/lib/client/api";
import { TYPE_LABELS, formatWhen } from "@/lib/client/format";
import type {
  EntryListItem,
  Folder,
  FoldersResponse,
  OrganizeRun,
  PendingRecording,
  Reminder,
} from "@/lib/client/types";

type Tab = "inbox" | "folders" | "reminders";

const refreshAll = (key: unknown) => typeof key === "string" && key.startsWith("/api/");

function EntryRow({ entry, folderPath, onOpen }: { entry: EntryListItem; folderPath?: string; onOpen: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        data-testid="entry-row"
        className="flex w-full flex-col gap-1 border-b border-line py-4 text-left"
      >
        <span className="flex items-baseline justify-between gap-4">
          <span className="text-[16.5px] leading-snug text-ink">{entry.title}</span>
          <span className="shrink-0 text-[12px] text-ink-faint">{formatWhen(entry.occurredAt)}</span>
        </span>
        {entry.summary ? <span className="line-clamp-2 text-[14px] leading-snug text-ink-soft">{entry.summary}</span> : null}
        <span className="text-[11.5px] uppercase tracking-[0.14em] text-ink-faint">
          {TYPE_LABELS[entry.type]}
          {folderPath ? ` · ${folderPath}` : ""}
        </span>
      </button>
    </li>
  );
}

function PendingRow({ recording, onDismiss }: { recording: PendingRecording; onDismiss: () => void }) {
  if (recording.status === "failed") {
    return (
      <li className="flex items-center justify-between gap-4 border-b border-line py-4">
        <span className="text-[14.5px] text-ink-soft">
          {recording.error ?? "This recording could not be processed."}
          <span className="block text-[12px] text-ink-faint">{formatWhen(recording.startedAt)}</span>
        </span>
        <button type="button" onClick={onDismiss} className="min-h-11 shrink-0 text-[14px] text-ink-soft hover:text-ink">
          Dismiss
        </button>
      </li>
    );
  }
  return (
    <li className="shimmer flex items-baseline justify-between gap-4 border-b border-line py-4" data-testid="pending-row">
      <span className="text-[16px] text-ink-soft">Listening back to your recording</span>
      <span className="shrink-0 text-[12px] text-ink-faint">{formatWhen(recording.startedAt)}</span>
    </li>
  );
}

function Empty({ children }: { children: string }) {
  return <p className="mx-auto max-w-[19rem] pt-16 text-center text-[15px] leading-relaxed text-ink-soft">{children}</p>;
}

/** The Organize button, its progress, and the "Undo" that follows it. */
function Organize({ inboxCount }: { inboxCount: number }) {
  const { mutate } = useSWRConfig();
  const { data } = useSWR<{ run: OrganizeRun | null }>("/api/organize");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [undoable, setUndoable] = useState<string | null>(null);

  async function organize() {
    setBusy(true);
    setMessage(null);
    setUndoable(null);
    try {
      const { result } = await api<{ result: { runId: string; summary: string; filed: number } | null }>(
        "/api/organize",
        { method: "POST" },
      );
      setMessage(result ? result.summary : "Nothing needed filing.");
      setUndoable(result && result.filed > 0 ? result.runId : null);
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : "Organizing did not finish. Please try again.");
    } finally {
      setBusy(false);
      await mutate(refreshAll);
    }
  }

  async function undo(runId: string) {
    setUndoable(null);
    try {
      await api(`/api/organize/${runId}/undo`, { method: "POST" });
      setMessage("Put back in the inbox.");
    } catch {
      setMessage("That could not be undone.");
    }
    await mutate(refreshAll);
  }

  // After a reload, still offer to undo a run from the last ten minutes.
  const recent =
    !message && data?.run && !data.run.undone && data.run.filed > 0 && data.run.recent
      ? data.run
      : null;
  const shownMessage = message ?? recent?.summary ?? null;
  const shownUndo = undoable ?? recent?.id ?? null;

  if (inboxCount === 0 && !shownMessage) return null;

  return (
    <div className="flex flex-col items-center gap-3 pb-2 pt-1">
      {inboxCount > 0 ? (
        <button
          type="button"
          onClick={() => void organize()}
          disabled={busy}
          data-testid="organize-button"
          className={`flex min-h-12 items-center gap-2.5 rounded-full bg-surface px-6 text-[15px] text-ink shadow-[0_8px_20px_-12px_rgba(var(--shadow),0.4)] transition-opacity ${busy ? "shimmer" : ""}`}
        >
          <SparkIcon width={18} height={18} className="text-ink-soft" />
          {busy ? "Organizing" : `Organize ${inboxCount} ${inboxCount === 1 ? "note" : "notes"}`}
        </button>
      ) : null}
      {shownMessage ? (
        <div className="fade flex max-w-[22rem] flex-col items-center text-center text-[13.5px] leading-relaxed text-ink-soft">
          <p data-testid="organize-message" aria-live="polite">
            {shownMessage}
          </p>
          {shownUndo ? (
            <button
              type="button"
              onClick={() => void undo(shownUndo)}
              className="min-h-11 min-w-11 px-3 text-ink underline underline-offset-4"
              data-testid="organize-undo"
            >
              Undo
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function FolderList({ folders, onOpen }: { folders: Folder[]; onOpen: (folder: Folder) => void }) {
  const { mutate } = useSWRConfig();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");

  // Children directly under their parent, indented.
  const ordered: { folder: Folder; depth: number }[] = [];
  const add = (parentId: string | null, depth: number) => {
    for (const folder of folders.filter((item) => item.parentId === parentId)) {
      ordered.push({ folder, depth });
      add(folder.id, depth + 1);
    }
  };
  add(null, 0);

  async function create() {
    // Pressing Enter also takes focus away from the field; only act once.
    if (!adding) return;
    const trimmed = name.trim();
    setAdding(false);
    setName("");
    if (!trimmed) return;
    await api("/api/folders", { json: { name: trimmed } });
    await mutate(refreshAll);
  }

  return (
    <ul>
      {ordered.map(({ folder, depth }) => (
        <li key={folder.id}>
          <button
            type="button"
            onClick={() => onOpen(folder)}
            data-testid="folder-row"
            className="flex min-h-14 w-full items-center justify-between gap-3 border-b border-line text-left"
            style={{ paddingLeft: depth * 22 }}
          >
            <span className="flex items-center gap-3 text-[16px] text-ink">
              <FolderIcon className="text-ink-faint" width={20} height={20} />
              {folder.name}
            </span>
            <span className="flex items-center gap-2 text-[13px] text-ink-faint">
              {folder.count > 0 ? folder.count : ""}
              <ChevronIcon width={18} height={18} />
            </span>
          </button>
        </li>
      ))}
      <li>
        {adding ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
            className="flex min-h-14 items-center gap-3 border-b border-line"
          >
            <FolderIcon className="text-ink-faint" width={20} height={20} />
            <input
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              onBlur={() => void create()}
              placeholder="Folder name"
              aria-label="New folder name"
              maxLength={80}
              className="h-11 w-full bg-transparent text-[16px] text-ink outline-none placeholder:text-ink-faint"
            />
          </form>
        ) : (
          <button type="button" onClick={() => setAdding(true)} className="min-h-14 text-[15px] text-ink-soft hover:text-ink">
            New folder
          </button>
        )}
      </li>
    </ul>
  );
}

function FolderView({ folder, onBack, onOpenEntry }: { folder: Folder; onBack: () => void; onOpenEntry: (id: string) => void }) {
  const { mutate } = useSWRConfig();
  const { data } = useSWR<{ entries: EntryListItem[] }>(`/api/entries?folder=${folder.id}`);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(folder.name);
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function rename() {
    setRenaming(false);
    const trimmed = name.trim();
    if (!trimmed || trimmed === folder.name) return setName(folder.name);
    await api(`/api/folders/${folder.id}`, { method: "PATCH", json: { name: trimmed } });
    await mutate(refreshAll);
  }

  async function remove() {
    await api(`/api/folders/${folder.id}`, { method: "DELETE" });
    onBack();
    await mutate(refreshAll);
  }

  return (
    <div className="fade">
      <button type="button" onClick={onBack} className="flex min-h-11 items-center gap-1 text-[14px] text-ink-soft hover:text-ink">
        <ChevronIcon width={16} height={16} className="rotate-180" />
        Folders
      </button>
      <div className="flex items-center justify-between gap-4 pb-2 pt-1">
        {renaming ? (
          <form
            className="flex-1"
            onSubmit={(event) => {
              event.preventDefault();
              void rename();
            }}
          >
            <input
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              onBlur={() => void rename()}
              aria-label="Folder name"
              maxLength={80}
              className="h-11 w-full bg-transparent text-[22px] font-light text-ink outline-none"
            />
          </form>
        ) : (
          <h2 className="text-[22px] font-light tracking-tight text-ink" data-testid="folder-title">
            {folder.path}
          </h2>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-5 pb-2 text-[14px] text-ink-soft">
        {confirmDelete ? (
          <>
            <span>Delete folder? Its notes go back to the inbox.</span>
            <button type="button" onClick={() => void remove()} className="min-h-11 min-w-11 text-clay">
              Delete
            </button>
            <button type="button" onClick={() => setConfirmDelete(false)} className="min-h-11 min-w-11">
              Keep
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={() => setRenaming(true)} className="min-h-11 min-w-11 hover:text-ink">
              Rename
            </button>
            <button type="button" onClick={() => setConfirmDelete(true)} className="min-h-11 min-w-11 hover:text-ink">
              Delete
            </button>
          </>
        )}
      </div>
      <ul>
        {data?.entries.map((entry) => <EntryRow key={entry.id} entry={entry} onOpen={() => onOpenEntry(entry.id)} />)}
      </ul>
      {data && data.entries.length === 0 ? <Empty>This folder is empty.</Empty> : null}
    </div>
  );
}

function Reminders() {
  const { mutate } = useSWRConfig();
  const { data } = useSWR<{ open: Reminder[]; done: Reminder[] }>("/api/reminders");
  const [showDone, setShowDone] = useState(false);

  async function toggle(id: string, done: boolean) {
    await api(`/api/reminders/${id}`, { method: "PATCH", json: { done } });
    await mutate(refreshAll);
  }

  if (!data) return null;
  if (data.open.length === 0 && data.done.length === 0) {
    return <Empty>No reminders yet. Say &quot;remind me to…&quot; in a recording and it will appear here.</Empty>;
  }
  return (
    <div className="fade">
      {data.open.length === 0 ? <p className="py-6 text-center text-[15px] text-ink-soft">All done.</p> : null}
      <ul data-testid="reminders-open">
        {data.open.map((reminder) => (
          <ReminderRow key={reminder.id} reminder={reminder} onToggle={(done) => void toggle(reminder.id, done)} />
        ))}
      </ul>
      {data.done.length > 0 ? (
        <>
          <button
            type="button"
            onClick={() => setShowDone(!showDone)}
            aria-expanded={showDone}
            className="mt-4 flex min-h-11 items-center gap-1 text-[13.5px] text-ink-soft"
          >
            Done ({data.done.length})
            <ChevronIcon width={16} height={16} className={`transition-transform ${showDone ? "rotate-90" : ""}`} />
          </button>
          {showDone ? (
            <ul className="fade">
              {data.done.map((reminder) => (
                <ReminderRow key={reminder.id} reminder={reminder} onToggle={(done) => void toggle(reminder.id, done)} />
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export default function NotesPage() {
  const { mutate } = useSWRConfig();
  const [tab, setTab] = useState<Tab>("inbox");
  const [openFolderId, setOpenFolderId] = useState<string | null>(null);
  const [openEntryId, setOpenEntryId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");

  // Search a moment after typing stops.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const { data: folderData } = useSWR<FoldersResponse>("/api/folders");
  const { data: pending } = useSWR<{ recordings: PendingRecording[] }>("/api/recordings", {
    // Keep checking while something is still being transcribed.
    refreshInterval: (latest) => (latest?.recordings.some((recording) => recording.status !== "failed") ? 2500 : 0),
  });
  const { data: inbox } = useSWR<{ entries: EntryListItem[] }>(query ? null : "/api/entries?folder=inbox");
  const { data: results } = useSWR<{ entries: EntryListItem[] }>(
    query ? `/api/entries?folder=all&q=${encodeURIComponent(query)}` : null,
  );
  const { data: reminderData } = useSWR<{ open: Reminder[] }>("/api/reminders");

  // When a recording finishes processing, its note should appear straight away.
  const working = pending?.recordings.filter((recording) => recording.status !== "failed").length ?? 0;
  useEffect(() => {
    void mutate((key) => typeof key === "string" && key.startsWith("/api/") && key !== "/api/recordings");
  }, [working, mutate]);

  const folders = folderData?.folders ?? [];
  const paths = new Map(folders.map((folder) => [folder.id, folder.path]));
  const openFolder = folders.find((folder) => folder.id === openFolderId) ?? null;
  const inboxCount = folderData?.inboxCount ?? 0;
  const openReminders = reminderData?.open.length ?? 0;

  async function dismiss(recordingId: string) {
    await api(`/api/recordings/${recordingId}`, { method: "DELETE" });
    await mutate(refreshAll);
  }

  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: "inbox", label: "Inbox", count: inboxCount },
    { id: "folders", label: "Folders", count: 0 },
    { id: "reminders", label: "Reminders", count: openReminders },
  ];

  return (
    <main className="screen mx-auto flex max-w-2xl flex-col">
      <ScreenHeader
        title="Notes"
        right={
          <Link href="/settings" aria-label="Account and settings" className="grid h-11 w-11 place-items-center rounded-full text-ink-soft hover:text-ink">
            <SettingsIcon />
          </Link>
        }
      />

      <div className="px-6">
        <label className="flex h-11 items-center gap-2.5 rounded-full bg-surface px-4 text-ink-faint">
          <SearchIcon width={18} height={18} />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search your notes"
            aria-label="Search your notes"
            className="h-11 w-full bg-transparent text-[16px] text-ink outline-none placeholder:text-ink-faint"
          />
        </label>
      </div>

      {query ? (
        <section className="fade flex-1 px-6 pb-10 pt-3" aria-label="Search results">
          <ul data-testid="search-results">
            {results?.entries.map((entry) => (
              <EntryRow
                key={entry.id}
                entry={entry}
                folderPath={entry.folderId ? paths.get(entry.folderId) : "Inbox"}
                onOpen={() => setOpenEntryId(entry.id)}
              />
            ))}
          </ul>
          {results && results.entries.length === 0 ? <Empty>Nothing found for that.</Empty> : null}
        </section>
      ) : (
        <>
          <div className="flex gap-7 px-6 pb-1 pt-5" role="tablist" aria-label="Notes sections">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                onClick={() => {
                  setTab(item.id);
                  setOpenFolderId(null);
                }}
                className={`min-h-11 text-[15px] transition-colors ${tab === item.id ? "text-ink" : "text-ink-faint hover:text-ink-soft"}`}
              >
                {item.label}
                {item.count > 0 ? <span className="ml-1.5 text-[12.5px] text-ink-soft">{item.count}</span> : null}
              </button>
            ))}
          </div>

          <section className="flex-1 px-6 pb-10 pt-2" role="tabpanel">
            {tab === "inbox" ? (
              <div className="fade">
                <Organize inboxCount={inboxCount} />
                <ul data-testid="inbox-list">
                  {pending?.recordings.map((recording) => (
                    <PendingRow key={recording.id} recording={recording} onDismiss={() => void dismiss(recording.id)} />
                  ))}
                  {inbox?.entries.map((entry) => (
                    <EntryRow key={entry.id} entry={entry} onOpen={() => setOpenEntryId(entry.id)} />
                  ))}
                </ul>
                {inbox && inbox.entries.length === 0 && (pending?.recordings.length ?? 0) === 0 ? (
                  <Empty>Nothing waiting. Hold the button and say what is on your mind.</Empty>
                ) : null}
              </div>
            ) : null}

            {tab === "folders" ? (
              openFolder ? (
                <FolderView folder={openFolder} onBack={() => setOpenFolderId(null)} onOpenEntry={setOpenEntryId} />
              ) : (
                <div className="fade">
                  <FolderList folders={folders} onOpen={(folder) => setOpenFolderId(folder.id)} />
                </div>
              )
            ) : null}

            {tab === "reminders" ? <Reminders /> : null}
          </section>
        </>
      )}

      {openEntryId ? <EntrySheet entryId={openEntryId} onClose={() => setOpenEntryId(null)} /> : null}
    </main>
  );
}
