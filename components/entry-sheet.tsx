"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import useSWR, { useSWRConfig } from "swr";
import { api } from "@/lib/client/api";
import { TYPE_LABELS, formatDuration, formatDue, formatWhen } from "@/lib/client/format";
import type { EntryDetail, FoldersResponse, Reminder } from "@/lib/client/types";
import { useAutoGrow } from "@/lib/client/use-auto-grow";
import { CheckIcon, ChevronIcon, CloseIcon, FolderIcon, PauseIcon, PlayIcon } from "./icons";

const refreshAll = (key: unknown) => typeof key === "string" && key.startsWith("/api/");

const clock = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

type AudioPart = { idx: number; durationMs: number };

/**
 * Plays the original audio. Long recordings are stored in several parts; they
 * play one after another and are shown as one continuous line.
 */
function AudioPlayer({ entryId, parts, totalMs }: { entryId: string; parts: AudioPart[]; totalMs: number }) {
  const element = useRef<HTMLAudioElement>(null);
  // A position still to apply once the audio has loaded, and whether to start playing then.
  const pending = useRef<{ offset: number; play: boolean } | null>(null);
  const [part, setPart] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [failed, setFailed] = useState(false);

  // Where each part starts on the whole line. Older parts without a stored length share the total evenly.
  const { starts, total } = useMemo(() => {
    const known = parts.every((item) => item.durationMs > 0);
    const lengths = parts.map((item) => (known ? item.durationMs : Math.max(totalMs, 1000) / parts.length));
    const starts: number[] = [];
    let sum = 0;
    for (const length of lengths) {
      starts.push(sum);
      sum += length;
    }
    return { starts, total: sum };
  }, [parts, totalMs]);

  // After moving to another part, carry on playing if we were.
  useEffect(() => {
    if (pending.current?.play) void element.current?.play().catch(() => setFailed(true));
  }, [part]);

  function moveTo(ms: number, play: boolean) {
    const target = Math.min(Math.max(ms, 0), total);
    let index = parts.length - 1;
    for (let i = 0; i < parts.length - 1; i++) {
      if (target < starts[i + 1]) {
        index = i;
        break;
      }
    }
    const offset = (target - starts[index]) / 1000;
    const audio = element.current;
    setPosition(target);
    if (!audio) return;
    if (index === part && audio.readyState >= 1) {
      audio.currentTime = offset;
      if (play && audio.paused) void audio.play().catch(() => setFailed(true));
    } else {
      pending.current = { offset, play };
      if (index !== part) setPart(index);
      else if (play) void audio.play().catch(() => setFailed(true));
    }
  }

  function toggle() {
    const audio = element.current;
    if (!audio) return;
    if (!audio.paused) audio.pause();
    else if (position >= total - 200) moveTo(0, true);
    else void audio.play().catch(() => setFailed(true));
  }

  if (failed) return <p className="py-2 text-[14px] text-ink-soft">This recording cannot be played here.</p>;

  return (
    <div className="flex items-center gap-3" data-testid="audio-player">
      <audio
        ref={element}
        preload="none"
        src={`/api/entries/${entryId}/audio/${parts[part].idx}`}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onError={() => setFailed(true)}
        onLoadedMetadata={(event) => {
          const waiting = pending.current;
          pending.current = null;
          if (waiting && waiting.offset > 0) event.currentTarget.currentTime = waiting.offset;
        }}
        onTimeUpdate={(event) => {
          if (!pending.current) setPosition(Math.min(total, starts[part] + event.currentTarget.currentTime * 1000));
        }}
        onEnded={() => {
          if (part + 1 < parts.length) {
            pending.current = { offset: 0, play: true };
            setPart(part + 1);
          } else {
            setPlaying(false);
            setPosition(total);
          }
        }}
      />
      <button
        type="button"
        onClick={toggle}
        aria-label={playing ? "Pause recording" : "Play recording"}
        className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-surface text-ink transition-colors hover:text-ink-soft"
      >
        {playing ? <PauseIcon width={20} height={20} /> : <PlayIcon width={20} height={20} className="translate-x-px" />}
      </button>
      <input
        type="range"
        className="scrub"
        min={0}
        max={Math.round(total)}
        step={100}
        value={Math.round(position)}
        onChange={(event) => moveTo(Number(event.target.value), playing)}
        aria-label="Position in the recording"
        aria-valuetext={`${clock(position)} of ${clock(total)}`}
        style={{ "--played": `${total > 0 ? (position / total) * 100 : 0}%` } as CSSProperties}
      />
      <span className="shrink-0 text-[13px] tabular-nums text-ink-soft">
        {clock(position)} / {clock(total)}
      </span>
    </div>
  );
}

function ReminderRow({ reminder, onToggle }: { reminder: Reminder; onToggle: (done: boolean) => void }) {
  const done = reminder.doneAt !== null;
  const due = reminder.dueAt ? formatDue(reminder.dueAt, reminder.hasTime) : null;
  return (
    <li className="flex items-start gap-3 py-2.5">
      {/* The circle is small; the area a thumb can hit around it is 44 px. */}
      <button
        type="button"
        role="checkbox"
        aria-checked={done}
        aria-label={done ? `Mark as not done: ${reminder.text}` : `Mark as done: ${reminder.text}`}
        onClick={() => onToggle(!done)}
        className="-mx-2.5 -mb-2.5 -mt-2 grid h-11 w-11 shrink-0 place-items-center"
      >
        <span
          className={`grid h-6 w-6 place-items-center rounded-full border transition-colors ${done ? "border-ink-soft bg-ink-soft text-sand" : "border-ink-faint text-transparent"}`}
        >
          <CheckIcon width={14} height={14} strokeWidth={2} />
        </span>
      </button>
      <div className="min-w-0">
        <p className={`text-[15px] leading-snug ${done ? "text-ink-faint line-through" : "text-ink"}`}>{reminder.text}</p>
        {due && !done ? (
          <p className={`mt-0.5 text-[12.5px] ${due.overdue ? "text-clay" : "text-ink-soft"}`}>{due.label}</p>
        ) : null}
      </div>
    </li>
  );
}

/** Renders the note text: lines starting with "- " become a list, short lines ending in ":" or without a full stop become headings. */
function Body({ text }: { text: string }) {
  const blocks: { kind: "p" | "li" | "h"; text: string }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (/^[-•*]\s+/.test(line)) blocks.push({ kind: "li", text: line.replace(/^[-•*]\s+/, "") });
    else if (/^#{1,4}\s+/.test(line)) blocks.push({ kind: "h", text: line.replace(/^#{1,4}\s+/, "") });
    else if (line.length < 40 && /:$/.test(line)) blocks.push({ kind: "h", text: line.replace(/:$/, "") });
    else blocks.push({ kind: "p", text: line });
  }
  return (
    <div className="flex flex-col gap-2.5 text-[16px] leading-relaxed text-ink">
      {blocks.map((block, index) =>
        block.kind === "h" ? (
          <h3 key={index} className="mt-2 text-[12.5px] font-medium uppercase tracking-[0.14em] text-ink-soft">
            {block.text}
          </h3>
        ) : block.kind === "li" ? (
          <p key={index} className="flex gap-3">
            <span aria-hidden className="mt-[0.7em] h-1 w-1 shrink-0 rounded-full bg-ink-faint" />
            <span>{block.text}</span>
          </p>
        ) : (
          <p key={index}>{block.text}</p>
        ),
      )}
    </div>
  );
}

function SectionTitle({ children }: { children: string }) {
  return <h3 className="mb-1 text-[12.5px] font-medium uppercase tracking-[0.14em] text-ink-soft">{children}</h3>;
}

export function EntrySheet({ entryId, onClose }: { entryId: string; onClose: () => void }) {
  const { mutate } = useSWRConfig();
  const { data, error } = useSWR<{ entry: EntryDetail }>(`/api/entries/${entryId}`);
  const { data: folderData } = useSWR<FoldersResponse>("/api/folders");
  const entry = data?.entry;

  // null means "showing the saved title"; a string is an edit in progress.
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const title = titleDraft ?? entry?.title ?? "";
  const [picking, setPicking] = useState(false);
  const [showTranscript, setShowTranscript] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const titleBox = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(titleBox, title);

  useEffect(() => {
    closeButton.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  async function patch(body: Record<string, unknown>) {
    await api(`/api/entries/${entryId}`, { method: "PATCH", json: body });
    await mutate(refreshAll);
  }

  async function toggleReminder(id: string, done: boolean) {
    await api(`/api/reminders/${id}`, { method: "PATCH", json: { done } });
    await mutate(refreshAll);
  }

  async function remove() {
    await api(`/api/entries/${entryId}`, { method: "DELETE" });
    onClose();
    await mutate(refreshAll);
  }

  const folders = folderData?.folders ?? [];
  const currentFolder = folders.find((folder) => folder.id === entry?.folderId);

  return (
    <div className="fade fixed inset-0 z-40 bg-sand" role="dialog" aria-modal="true" aria-label={entry?.title ?? "Note"}>
      <div className="screen sheet mx-auto flex h-dvh max-w-2xl flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between px-3">
          <button
            ref={closeButton}
            type="button"
            onClick={onClose}
            aria-label="Close note"
            className="grid h-11 w-11 place-items-center rounded-full text-ink-soft hover:text-ink"
          >
            <CloseIcon />
          </button>
          {entry ? (
            <span className="text-[12.5px] uppercase tracking-[0.16em] text-ink-soft">{TYPE_LABELS[entry.type]}</span>
          ) : null}
          <span className="w-11" />
        </header>

        <div className="flex-1 overflow-y-auto px-6 pb-16">
          {error ? <p className="pt-10 text-center text-ink-soft">This note could not be opened.</p> : null}
          {!entry && !error ? <p className="shimmer pt-10 text-center text-ink-faint">Opening</p> : null}
          {entry ? (
            <article className="flex flex-col gap-7 pt-2" data-testid="entry-detail">
              <div>
                <textarea
                  ref={titleBox}
                  value={title}
                  rows={1}
                  aria-label="Title"
                  onChange={(event) => setTitleDraft(event.target.value.replace(/\n/g, " "))}
                  onBlur={() => {
                    if (title.trim() && title.trim() !== entry.title) void patch({ title: title.trim() });
                    else setTitleDraft(null);
                  }}
                  className="field-sizing-content w-full resize-none bg-transparent text-[26px] font-light leading-tight tracking-tight text-ink outline-none"
                />
                <p className="mt-2 text-[13px] text-ink-soft">
                  {formatWhen(entry.occurredAt)}
                  {entry.recording ? ` · ${formatDuration(entry.recording.durationMs)}` : ""}
                </p>
              </div>

              {entry.summary ? <p className="text-[17px] leading-relaxed text-ink-soft">{entry.summary}</p> : null}

              {entry.reminders.length > 0 ? (
                <section>
                  <SectionTitle>Reminders</SectionTitle>
                  <ul>
                    {entry.reminders.map((reminder) => (
                      <ReminderRow
                        key={reminder.id}
                        reminder={reminder}
                        onToggle={(done) => void toggleReminder(reminder.id, done)}
                      />
                    ))}
                  </ul>
                </section>
              ) : null}

              {entry.keyPoints.length > 0 ? (
                <section>
                  <SectionTitle>Key points</SectionTitle>
                  <ul className="flex flex-col gap-2 text-[16px] leading-relaxed">
                    {entry.keyPoints.map((point, index) => (
                      <li key={index} className="flex gap-3">
                        <span aria-hidden className="mt-[0.7em] h-1 w-1 shrink-0 rounded-full bg-ink-faint" />
                        <span>{point}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {entry.actionItems.length > 0 ? (
                <section>
                  <SectionTitle>Actions</SectionTitle>
                  <ul className="flex flex-col gap-2 text-[16px] leading-relaxed">
                    {entry.actionItems.map((item, index) => (
                      <li key={index} className="flex gap-3">
                        <span aria-hidden className="mt-[0.7em] h-1 w-1 shrink-0 rounded-full bg-ink-faint" />
                        <span>
                          {item.text}
                          {item.owner ? <span className="text-ink-soft"> · {item.owner}</span> : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              <section>
                <SectionTitle>Note</SectionTitle>
                <Body text={entry.body} />
              </section>

              <section className="flex flex-col gap-1 border-t border-line pt-5">
                <button
                  type="button"
                  onClick={() => setPicking(!picking)}
                  aria-expanded={picking}
                  className="flex min-h-11 items-center justify-between gap-3 text-left text-[15px] text-ink"
                >
                  <span className="flex items-center gap-3">
                    <FolderIcon className="text-ink-soft" />
                    <span data-testid="entry-folder">{currentFolder ? currentFolder.path : "Inbox (not filed yet)"}</span>
                  </span>
                  <ChevronIcon className={`text-ink-faint transition-transform ${picking ? "rotate-90" : ""}`} />
                </button>
                {picking ? (
                  <ul className="fade mb-2 flex flex-col rounded-2xl bg-surface p-1.5">
                    {[{ id: null as string | null, path: "Inbox" }, ...folders].map((folder) => {
                      const selected = (entry.folderId ?? null) === folder.id;
                      return (
                        <li key={folder.id ?? "inbox"}>
                          <button
                            type="button"
                            onClick={() => {
                              setPicking(false);
                              if (!selected) void patch({ folderId: folder.id });
                            }}
                            className={`flex min-h-11 w-full items-center justify-between rounded-xl px-3 text-left text-[15px] ${selected ? "text-ink" : "text-ink-soft hover:text-ink"}`}
                          >
                            {folder.path}
                            {selected ? <CheckIcon width={18} height={18} /> : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </section>

              {entry.recording ? (
                <section className="flex flex-col gap-4 border-t border-line pt-5">
                  {entry.recording.parts.length > 0 ? (
                    <div>
                      <SectionTitle>Recording</SectionTitle>
                      <AudioPlayer entryId={entry.id} parts={entry.recording.parts} totalMs={entry.recording.durationMs} />
                    </div>
                  ) : null}
                  {entry.recording.transcript ? (
                    <div>
                      <button
                        type="button"
                        onClick={() => setShowTranscript(!showTranscript)}
                        aria-expanded={showTranscript}
                        className="flex min-h-11 w-full items-center justify-between text-left text-[15px] text-ink"
                      >
                        Original words
                        <ChevronIcon className={`text-ink-faint transition-transform ${showTranscript ? "rotate-90" : ""}`} />
                      </button>
                      {showTranscript ? (
                        <p className="fade whitespace-pre-wrap pb-2 text-[15px] leading-relaxed text-ink-soft">
                          {entry.recording.transcript}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              ) : null}

              <section className="border-t border-line pt-5">
                {confirmDelete ? (
                  <div className="fade flex items-center gap-5 text-[15px]">
                    <span className="text-ink-soft">Delete this note?</span>
                    <button type="button" onClick={() => void remove()} className="min-h-11 min-w-11 text-clay">
                      Delete
                    </button>
                    <button type="button" onClick={() => setConfirmDelete(false)} className="min-h-11 min-w-11 text-ink-soft">
                      Keep
                    </button>
                  </div>
                ) : (
                  <button type="button" onClick={() => setConfirmDelete(true)} className="min-h-11 text-[15px] text-ink-soft hover:text-ink">
                    Delete note
                  </button>
                )}
              </section>
            </article>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export { ReminderRow };
