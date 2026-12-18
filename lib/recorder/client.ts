import { CHUNK_MS, RecorderController } from "./controller";
import { initialButtonState, transition, type ButtonEvent, type ButtonState } from "./machine";
import { createRecorderStore } from "./store";
import { createUploader, type RecorderApi, type UploadResult, type UploaderStatus } from "./uploader";

/**
 * The one recorder for the whole app in the browser: microphone, local
 * storage and background upload, wired together.
 */

function mapStatus(status: number): UploadResult {
  if (status === 401) return "unauthorized";
  if (status === 429) return "quota";
  if (status === 404) return "gone";
  if (status >= 500) throw new Error(`Server error ${status}`); // retried later
  return status < 300 ? "ok" : "rejected";
}

type Events = {
  status: (status: UploaderStatus) => void;
  /** The server has finished working on something; lists should refresh. */
  progress: () => void;
};

function createRecorderClient() {
  const store = createRecorderStore();
  const statusListeners = new Set<Events["status"]>();
  const progressListeners = new Set<Events["progress"]>();
  let lastStatus: UploaderStatus = { unsynced: 0, blocked: null, needsSignIn: false };
  const announceProgress = () => {
    for (const listener of progressListeners) listener();
  };

  const recorderApi: RecorderApi = {
    async uploadSegment(recording, segment) {
      const response = await fetch(`/api/recordings/${recording.id}/segments/${segment.idx}`, {
        method: "PUT",
        credentials: "same-origin",
        headers: {
          "content-type": segment.mime || recording.mime,
          "x-duration-ms": String(segment.durationMs),
          "x-started-at": String(recording.startedAt),
          "x-timezone": recording.timezone,
        },
        body: segment.data,
      });
      return mapStatus(response.status);
    },
    async finish(recordingId, input) {
      const response = await fetch(`/api/recordings/${recordingId}/finish`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      const result = mapStatus(response.status);
      // If the server no longer knows this recording there is nothing more to send.
      return result === "gone" || result === "rejected" ? "ok" : result;
    },
    process(recordingId) {
      announceProgress();
      void fetch(`/api/recordings/${recordingId}/process`, { method: "POST", credentials: "same-origin" })
        .catch(() => undefined)
        .finally(announceProgress);
    },
  };

  const uploader = createUploader({
    store,
    api: recorderApi,
    onStatus: (status) => {
      lastStatus = status;
      for (const listener of statusListeners) listener(status);
    },
    onDelivered: announceProgress,
  });

  const controller = new RecorderController({ store, onAudioReady: () => void uploader.kick() });

  // The button's state lives here rather than in a screen, so a recording
  // that is running keeps its button state when the person looks at another page.
  let buttonState: ButtonState = initialButtonState;
  const buttonListeners = new Set<() => void>();
  function press(event: ButtonEvent) {
    const { state, effect } = transition(buttonState, event);
    if (state !== buttonState) {
      buttonState = state;
      for (const listener of buttonListeners) listener();
    }
    if (effect === "start") {
      void controller.start().then((live) => press(live ? { type: "started", at: performance.now() } : { type: "ended" }));
    } else if (effect === "stop") {
      void controller.stop();
    }
  }
  // The recording can end without the button (microphone lost, time limit).
  controller.subscribe(() => {
    if (controller.getSnapshot().phase === "idle" && buttonState.name !== "idle") press({ type: "ended" });
  });

  /** Run once when the app opens: rescue anything cut off last time, then sync. */
  let started = false;
  async function startup() {
    if (started) return;
    started = true;
    try {
      await store.recoverInterrupted(controller.activeRecordingId, CHUNK_MS);
    } catch (error) {
      console.error("[recorder] recovery failed", error);
    }
    void uploader.kick();
    window.addEventListener("online", () => void uploader.kick());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void uploader.kick();
    });
    // Ask the server to pick up anything it left unfinished.
    void fetch("/api/process-pending", { method: "POST", credentials: "same-origin" })
      .catch(() => undefined)
      .finally(announceProgress);
  }

  return {
    controller,
    button: {
      dispatch: press,
      getState: () => buttonState,
      subscribe(listener: () => void) {
        buttonListeners.add(listener);
        return () => {
          buttonListeners.delete(listener);
        };
      },
    },
    startup,
    kick: () => uploader.kick(),
    getStatus: () => lastStatus,
    onStatus(listener: Events["status"]) {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
    onProgress(listener: Events["progress"]) {
      progressListeners.add(listener);
      return () => {
        progressListeners.delete(listener);
      };
    },
  };
}

export type RecorderClient = ReturnType<typeof createRecorderClient>;

let instance: RecorderClient | undefined;

export function getRecorderClient(): RecorderClient {
  instance ??= createRecorderClient();
  return instance;
}
