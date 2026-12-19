"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import useSWR from "swr";
import { ChatIcon, NotesIcon } from "@/components/icons";
import { RecordButton } from "@/components/record-button";
import { api } from "@/lib/client/api";
import { HOLD_MS } from "@/lib/recorder/machine";
import { useRecorder } from "@/lib/recorder/use-recorder";

type Me = { inboxCount: number; openReminders: number; usage: { blocked: string | null } };

function formatElapsed(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}

/** Ticks while recording and returns how long the recording has run. */
function useElapsed(startedAt: number | null) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (startedAt === null) return;
    const tick = () => setElapsed(Date.now() - startedAt);
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [startedAt]);
  return startedAt === null ? 0 : elapsed;
}

// How many recordings this device has made, so the hint can fade away after the first few.
const HINT_KEY = "ideaguru.recordings-made";
const HINT_EVENT = "ideaguru:recordings-made";
const subscribeToCount = (listener: () => void) => {
  window.addEventListener(HINT_EVENT, listener);
  return () => window.removeEventListener(HINT_EVENT, listener);
};
const readCount = () => Number(localStorage.getItem(HINT_KEY) ?? 0);

const subscribeToOnline = (listener: () => void) => {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
};

export default function Home() {
  const recorder = useRecorder();
  const { snapshot, status, pressed, latched } = recorder;
  const elapsed = useElapsed(snapshot.phase === "recording" ? snapshot.startedAt : null);
  const { data: me } = useSWR<Me>("/api/me", {
    fetcher: (path: string) => api<Me>(path, { headers: { "x-timezone": Intl.DateTimeFormat().resolvedOptions().timeZone } }),
  });

  // "Saved" appears briefly after each recording made while this screen is open.
  const recordingsMade = useSyncExternalStore<number | null>(subscribeToCount, readCount, () => null);
  const [acknowledged, setAcknowledged] = useState(snapshot.savedCount);
  const counted = useRef(snapshot.savedCount);
  useEffect(() => {
    if (snapshot.savedCount > counted.current) {
      counted.current = snapshot.savedCount;
      localStorage.setItem(HINT_KEY, String(readCount() + 1));
      window.dispatchEvent(new Event(HINT_EVENT));
    }
    const timer = setTimeout(() => setAcknowledged(snapshot.savedCount), 2600);
    return () => clearTimeout(timer);
  }, [snapshot.savedCount]);
  const showSaved = snapshot.savedCount > acknowledged;

  const online = useSyncExternalStore(subscribeToOnline, () => navigator.onLine, () => true);

  let hint = "";
  if (snapshot.message) hint = snapshot.message;
  else if (snapshot.phase === "starting") hint = "";
  else if (snapshot.phase === "recording") {
    if (latched) hint = "Tap to stop";
    else if (pressed && elapsed >= HOLD_MS) hint = "Release to stop";
  } else if (snapshot.phase === "saving") hint = "Saving";
  else if (showSaved) hint = "Saved";
  else if (recordingsMade !== null && recordingsMade < 3) hint = "Hold to talk, or tap to start";

  let sync = "";
  if (status.needsSignIn) sync = "Sign in again to send your recordings";
  else if (status.blocked === "quota" || me?.usage.blocked) sync = "Monthly limit reached. New recordings stay on this device.";
  else if (status.unsynced > 0 && !online) sync = "Offline. Kept safely on this device.";
  else if (status.unsynced > 0) sync = status.unsynced === 1 ? "Sending 1 recording" : `Sending ${status.unsynced} recordings`;

  const waiting = (me?.inboxCount ?? 0) > 0 || (me?.openReminders ?? 0) > 0;
  const recording = snapshot.phase === "recording";

  return (
    <main className="screen relative flex flex-col items-center">
      <div className="flex h-14 w-full items-center justify-center short:h-10">
        <span
          className={`text-[11px] font-medium uppercase tracking-[0.42em] text-ink-faint transition-opacity duration-700 ${recording ? "opacity-0" : "opacity-100"}`}
        >
          Ideaguru
        </span>
      </div>

      <div className="flex w-full flex-1 flex-col items-center justify-center gap-9 px-6 short:gap-4">
        <div
          className="h-12 text-[44px] font-extralight leading-none tabular-nums tracking-tight text-ink"
          role="timer"
          aria-live="off"
          data-testid="timer"
        >
          {recording ? <span className="fade">{formatElapsed(elapsed)}</span> : null}
        </div>

        <RecordButton
          phase={snapshot.phase}
          pressed={pressed}
          onPress={() => {
            recorder.clearMessage();
            recorder.press();
          }}
          onRelease={recorder.release}
          onCancel={recorder.cancel}
          onLevel={recorder.onLevel}
        />

        <div className="flex h-12 flex-col items-center gap-1.5 text-center" aria-live="polite">
          <p key={hint} className="rise max-w-[18rem] text-[15px] text-ink-soft" data-testid="hint">
            {hint}
          </p>
          {sync ? (
            <p className="fade max-w-[18rem] text-[12.5px] text-ink-faint" data-testid="sync">
              {sync}
            </p>
          ) : null}
        </div>
      </div>

      {/* On its side the phone has no room under the button, so the two links move to the bottom corners. */}
      <nav
        className={`flex w-full items-center justify-between px-9 pb-5 pt-2 transition-opacity duration-700 short:absolute short:bottom-[env(safe-area-inset-bottom)] short:left-[env(safe-area-inset-left)] short:right-[env(safe-area-inset-right)] short:w-auto ${recording ? "pointer-events-none opacity-0" : "opacity-100"}`}
        aria-label="Main"
        aria-hidden={recording}
      >
        <Link
          href="/notes"
          aria-label={waiting ? "Notes, new items waiting" : "Notes"}
          className="relative grid h-12 w-12 place-items-center rounded-full text-ink-soft transition-colors hover:text-ink"
          tabIndex={recording ? -1 : 0}
        >
          <NotesIcon />
          {waiting ? <span className="absolute right-2.5 top-2.5 h-1.5 w-1.5 rounded-full bg-clay" /> : null}
        </Link>
        <Link
          href="/chat"
          aria-label="Ask about your notes"
          className="grid h-12 w-12 place-items-center rounded-full text-ink-soft transition-colors hover:text-ink"
          tabIndex={recording ? -1 : 0}
        >
          <ChatIcon />
        </Link>
      </nav>
    </main>
  );
}
