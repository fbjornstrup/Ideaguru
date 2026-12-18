import type { LocalRecording, LocalSegment, RecorderStore } from "./store";

/** What the server said about one upload. Network failures throw instead. */
export type UploadResult = "ok" | "quota" | "gone" | "rejected" | "unauthorized";

export type RecorderApi = {
  uploadSegment(recording: LocalRecording, segment: LocalSegment & { data: ArrayBuffer }): Promise<UploadResult>;
  finish(recordingId: string, input: { segmentCount: number; durationMs: number }): Promise<UploadResult>;
  /** Asks the server to transcribe what it has. Fire and forget. */
  process(recordingId: string): void;
};

export type UploaderStatus = {
  /** Finished recordings still waiting to be fully handed to the server. */
  unsynced: number;
  blocked: "quota" | null;
  needsSignIn: boolean;
};

const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 60_000];

/**
 * Moves recordings from the device to the server, in the background, and keeps
 * trying until it works. Segments upload while a long recording is still
 * running, so little is left to send when it stops.
 */
export function createUploader(options: {
  store: RecorderStore;
  api: RecorderApi;
  onStatus?: (status: UploaderStatus) => void;
  /** Called when a recording has been fully handed over. */
  onDelivered?: (recordingId: string) => void;
  schedule?: (callback: () => void, ms: number) => unknown;
}) {
  const { store, api } = options;
  const schedule = options.schedule ?? ((callback, ms) => setTimeout(callback, ms));
  let running: Promise<void> | null = null;
  let again = false;
  let failures = 0;
  let retryPlanned = false;

  async function reportStatus(needsSignIn = false) {
    const recordings = await store.listRecordings();
    const finished = recordings.filter((recording) => recording.endedAt !== undefined);
    options.onStatus?.({
      unsynced: finished.length,
      blocked: finished.some((recording) => recording.blocked === "quota") ? "quota" : null,
      needsSignIn,
    });
  }

  /** Returns false when the whole run should pause (offline, signed out). */
  async function syncRecording(recording: LocalRecording): Promise<"continue" | "stop-signed-out"> {
    const segments = await store.listSegments(recording.id);

    for (const segment of segments) {
      if (segment.state !== "pending" || !segment.data) continue;
      const result = await api.uploadSegment(recording, { ...segment, data: segment.data });
      if (result === "unauthorized") return "stop-signed-out";
      if (result === "quota") {
        await store.updateRecording(recording.id, { blocked: "quota" });
        return "continue";
      }
      if (result === "gone") {
        // The server does not accept this recording at all; keeping it would retry forever.
        await store.deleteRecording(recording.id);
        return "continue";
      }
      await store.markSegment(recording.id, segment.idx, result === "ok" ? "uploaded" : "rejected");
      if (result === "ok") api.process(recording.id);
    }

    if (recording.blocked) await store.updateRecording(recording.id, { blocked: undefined });
    if (recording.endedAt === undefined) return "continue"; // still recording

    const after = await store.listSegments(recording.id);
    const uploaded = after.filter((segment) => segment.state === "uploaded").length;
    if (uploaded === 0) {
      await store.deleteRecording(recording.id);
      return "continue";
    }
    const result = await api.finish(recording.id, {
      segmentCount: uploaded,
      durationMs: recording.durationMs ?? 0,
    });
    if (result === "unauthorized") return "stop-signed-out";
    if (result === "quota") return "continue";
    api.process(recording.id);
    await store.deleteRecording(recording.id);
    options.onDelivered?.(recording.id);
    return "continue";
  }

  async function run() {
    do {
      again = false;
      let signedOut = false;
      try {
        for (const recording of await store.listRecordings()) {
          if ((await syncRecording(recording)) === "stop-signed-out") {
            signedOut = true;
            break;
          }
        }
        failures = 0;
      } catch {
        // Offline or the server is unreachable: try again later, a bit slower each time.
        const delay = RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)];
        failures += 1;
        if (!retryPlanned) {
          retryPlanned = true;
          schedule(() => {
            retryPlanned = false;
            kick();
          }, delay);
        }
      }
      await reportStatus(signedOut);
    } while (again);
  }

  /** Start a sync pass. Safe to call as often as you like. */
  function kick(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = run().finally(() => {
      running = null;
    });
    return running;
  }

  return { kick, reportStatus };
}
