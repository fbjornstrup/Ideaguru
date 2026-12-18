import type { RecorderStore } from "./store";

/** Audio is written to the device this often, so at most this much is ever lost. */
export const CHUNK_MS = 1000;
/** A new upload piece starts after this long, or this many bytes, whichever is first. */
const SEGMENT_MAX_MS = 3 * 60 * 1000;
const SEGMENT_MAX_BYTES = 3_000_000;
/** Shorter than this is an accidental touch, not a recording. */
const MIN_RECORDING_MS = 400;
const MAX_RECORDING_MS = 4 * 60 * 60 * 1000;
const MUTED_GRACE_MS = 4000;

export type RecorderPhase = "idle" | "starting" | "recording" | "saving";

export type RecorderSnapshot = {
  phase: RecorderPhase;
  /** Wall-clock time the current recording began, for the timer. */
  startedAt: number | null;
  /** Something the user should know, e.g. microphone access is off. */
  message: string | null;
  /** Counts up each time a recording is saved, so the screen can say "Saved". */
  savedCount: number;
};

type Segment = {
  idx: number;
  recorder: MediaRecorder;
  seq: number;
  bytes: number;
  startedAt: number;
  endedAt: number | null;
  writes: Promise<void>;
  sealed: Promise<void>;
};

type Options = {
  store: RecorderStore;
  /** Called whenever there is new audio ready to upload. */
  onAudioReady: () => void;
};

function pickMimeType(): string {
  if (typeof MediaRecorder === "undefined") return "";
  const agent = navigator.userAgent;
  const isSafari = /Safari\//.test(agent) && !/Chrome\/|Chromium\/|Android/.test(agent);
  // Safari's own format (MP4) is its most reliable; everything else prefers WebM.
  // Reports of speech-to-text refusing Safari's MP4 are about recordings made
  // in one piece. Recorded in one-second pieces and joined in order, as here,
  // it is the set-up most often reported to work, so the order stays. Newer
  // Safari can also record WebM; swap the first two entries if a real iPhone
  // ever proves MP4 wrong.
  const order = isSafari
    ? ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"]
    : ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  return order.find((type) => MediaRecorder.isTypeSupported(type)) ?? "";
}

function microphoneMessage(error: unknown) {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Microphone access is off. Allow it for this site to record.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone was found.";
  if (name === "NotReadableError") return "The microphone is being used by another app.";
  return "The microphone could not be started.";
}

/**
 * Owns the microphone. Writes audio to the device every second, cuts long
 * recordings into upload-sized pieces, and never leaves a recording half-saved.
 */
export class RecorderController {
  private snapshot: RecorderSnapshot = { phase: "idle", startedAt: null, message: null, savedCount: 0 };
  private listeners = new Set<() => void>();
  private levelListeners = new Set<(level: number) => void>();

  private stream: MediaStream | null = null;
  private recordingId: string | null = null;
  private mime = "";
  private current: Segment | null = null;
  private segments: Segment[] = [];
  private stopRequested = false;
  private wakeLock: WakeLockSentinel | null = null;
  private audioContext: AudioContext | null = null;
  private levelTimer: ReturnType<typeof setInterval> | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private mutedTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: Options) {
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibilityChange);
      window.addEventListener("pagehide", this.flush);
    }
  }

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Loudness of the voice, 0 to 1, many times a second. For the button's movement. */
  onLevel(listener: (level: number) => void) {
    this.levelListeners.add(listener);
    return () => this.levelListeners.delete(listener);
  }

  get activeRecordingId() {
    return this.recordingId;
  }

  clearMessage() {
    if (this.snapshot.message) this.update({ message: null });
  }

  private update(patch: Partial<RecorderSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** Returns true once the microphone is live. */
  async start(): Promise<boolean> {
    if (this.snapshot.phase !== "idle") return false;
    this.stopRequested = false;
    this.update({ phase: "starting", message: null });

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      this.update({ phase: "idle", message: "This browser cannot record audio." });
      return false;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (error) {
      this.update({ phase: "idle", message: microphoneMessage(error) });
      return false;
    }

    if (this.stopRequested) {
      for (const track of stream.getTracks()) track.stop();
      this.update({ phase: "idle" });
      return false;
    }

    try {
      this.stream = stream;
      this.mime = pickMimeType();
      this.recordingId = crypto.randomUUID();
      this.segments = [];
      const startedAt = Date.now();
      await this.options.store.createRecording({
        id: this.recordingId,
        startedAt,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        mime: this.mime || "audio/webm",
      });
      this.current = this.startSegment(0);
      // The browser may have chosen the format itself.
      if (!this.mime) this.mime = this.current.recorder.mimeType || "audio/webm";

      for (const track of stream.getAudioTracks()) {
        track.addEventListener("ended", this.onTrackEnded);
        track.addEventListener("mute", this.onTrackMuted);
        track.addEventListener("unmute", this.onTrackUnmuted);
      }
      this.maxTimer = setTimeout(() => void this.stop("This recording reached the 4 hour limit and was saved."), MAX_RECORDING_MS);
      void this.acquireWakeLock();
      this.startLevelMeter(stream);
      this.update({ phase: "recording", startedAt });
      return true;
    } catch {
      this.cleanup();
      this.update({ phase: "idle", startedAt: null, message: "The microphone could not be started." });
      return false;
    }
  }

  private startSegment(idx: number): Segment {
    const stream = this.stream!;
    const recordingId = this.recordingId!;
    const recorder = new MediaRecorder(stream, {
      ...(this.mime ? { mimeType: this.mime } : {}),
      audioBitsPerSecond: 32_000,
    });

    let resolveSealed!: () => void;
    const segment: Segment = {
      idx,
      recorder,
      seq: 0,
      bytes: 0,
      startedAt: performance.now(),
      endedAt: null,
      writes: Promise.resolve(),
      sealed: new Promise<void>((resolve) => (resolveSealed = resolve)),
    };

    recorder.addEventListener("dataavailable", (event) => {
      if (!event.data || event.data.size === 0) return;
      const seq = segment.seq++;
      segment.bytes += event.data.size;
      const blob = event.data;
      segment.writes = segment.writes
        .then(async () => {
          const data = await blob.arrayBuffer();
          await this.options.store.appendChunk({ recordingId, segIdx: idx, seq, data, at: Date.now() });
        })
        .catch((error) => console.error("[recorder] could not save audio", error));
      this.maybeRotate(segment);
    });

    recorder.addEventListener("stop", () => {
      const durationMs = Math.round((segment.endedAt ?? performance.now()) - segment.startedAt);
      const mime = (this.mime || recorder.mimeType || "audio/webm").split(";")[0];
      void segment.writes
        .then(() => this.options.store.sealSegment(recordingId, idx, mime, durationMs))
        .catch((error) => console.error("[recorder] could not finish a piece", error))
        .then(() => {
          this.options.onAudioReady();
          resolveSealed();
        });
    });

    recorder.addEventListener("error", () => void this.stop("The recording was interrupted and has been saved."));

    recorder.start(CHUNK_MS);
    this.segments.push(segment);
    return segment;
  }

  /** Starts the next piece just before closing the current one, so no words fall in a gap. */
  private maybeRotate(segment: Segment) {
    if (segment !== this.current || this.snapshot.phase !== "recording") return;
    const limitMs = (globalThis as { __ideaguruSegmentMs?: number }).__ideaguruSegmentMs ?? SEGMENT_MAX_MS;
    const elapsed = performance.now() - segment.startedAt;
    if (elapsed < limitMs && segment.bytes < SEGMENT_MAX_BYTES) return;
    try {
      const next = this.startSegment(segment.idx + 1);
      this.current = next;
      segment.endedAt = performance.now();
      if (segment.recorder.state !== "inactive") segment.recorder.stop();
    } catch (error) {
      // If a second recorder cannot start, keep the current one going.
      console.error("[recorder] could not start the next piece", error);
    }
  }

  /** Stops and saves. Safe to call in any state. */
  async stop(message?: string): Promise<void> {
    if (this.snapshot.phase === "starting") {
      this.stopRequested = true;
      return;
    }
    if (this.snapshot.phase !== "recording") return;
    this.update({ phase: "saving" });

    const recordingId = this.recordingId!;
    const startedAt = this.snapshot.startedAt ?? Date.now();
    const now = performance.now();
    for (const segment of this.segments) {
      if (segment.recorder.state !== "inactive") {
        segment.endedAt ??= now;
        try {
          segment.recorder.stop();
        } catch {
          // Already stopping.
        }
      }
    }
    const sealed = Promise.all(this.segments.map((segment) => segment.sealed));
    await Promise.race([sealed, new Promise((resolve) => setTimeout(resolve, 6000))]);

    const durationMs = Date.now() - startedAt;
    let saved = false;
    try {
      if (durationMs < MIN_RECORDING_MS) {
        await this.options.store.deleteRecording(recordingId);
      } else {
        await this.options.store.endRecording(recordingId, Date.now(), durationMs);
        saved = true;
      }
    } catch (error) {
      console.error("[recorder] could not finish the recording", error);
    }

    this.cleanup();
    this.update({
      phase: "idle",
      startedAt: null,
      message: message ?? null,
      savedCount: this.snapshot.savedCount + (saved ? 1 : 0),
    });
    if (saved) this.options.onAudioReady();
  }

  private cleanup() {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.removeEventListener("ended", this.onTrackEnded);
        track.removeEventListener("mute", this.onTrackMuted);
        track.removeEventListener("unmute", this.onTrackUnmuted);
        track.stop();
      }
    }
    this.stream = null;
    this.recordingId = null;
    this.current = null;
    this.segments = [];
    if (this.maxTimer) clearTimeout(this.maxTimer);
    if (this.mutedTimer) clearTimeout(this.mutedTimer);
    if (this.levelTimer) clearInterval(this.levelTimer);
    this.maxTimer = this.mutedTimer = this.levelTimer = null;
    void this.audioContext?.close().catch(() => undefined);
    this.audioContext = null;
    void this.wakeLock?.release().catch(() => undefined);
    this.wakeLock = null;
    for (const listener of this.levelListeners) listener(0);
  }

  private onTrackEnded = () => {
    void this.stop("The microphone was interrupted. Your recording was saved up to that point.");
  };

  private onTrackMuted = () => {
    // A phone call or another app took the microphone. Give it a moment to come back.
    if (this.mutedTimer) clearTimeout(this.mutedTimer);
    this.mutedTimer = setTimeout(() => this.onTrackEnded(), MUTED_GRACE_MS);
  };

  private onTrackUnmuted = () => {
    if (this.mutedTimer) clearTimeout(this.mutedTimer);
    this.mutedTimer = null;
  };

  /** Pushes whatever the recorder is holding onto the device right now. */
  private flush = () => {
    try {
      if (this.current?.recorder.state === "recording") this.current.recorder.requestData();
    } catch {
      // Not supported everywhere; the one-second writes still protect the recording.
    }
  };

  private onVisibilityChange = () => {
    if (this.snapshot.phase !== "recording") return;
    if (document.visibilityState === "hidden") {
      this.flush();
      return;
    }
    // Back in view: on iPhone the microphone may have been cut while we were away.
    const track = this.stream?.getAudioTracks()[0];
    if (!track || track.readyState === "ended") this.onTrackEnded();
    else void this.acquireWakeLock();
  };

  /** Keeps the screen on while recording, where the browser allows it. */
  private async acquireWakeLock() {
    try {
      this.wakeLock = (await navigator.wakeLock?.request("screen")) ?? null;
    } catch {
      this.wakeLock = null;
    }
  }

  private startLevelMeter(stream: MediaStream) {
    try {
      const AudioContextClass =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextClass) return;
      const context = new AudioContextClass();
      this.audioContext = context;
      void context.resume().catch(() => undefined);
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      let smooth = 0;
      this.levelTimer = setInterval(() => {
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) {
          const centred = (sample - 128) / 128;
          sum += centred * centred;
        }
        const level = Math.min(1, Math.sqrt(sum / samples.length) * 4);
        smooth = smooth * 0.6 + level * 0.4;
        for (const listener of this.levelListeners) listener(smooth);
      }, 70);
    } catch {
      // The button simply stays still.
    }
  }
}
