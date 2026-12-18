import { openDB, type DBSchema, type IDBPDatabase } from "idb";

/**
 * Recordings live on the device first. Audio is written here second by second
 * while recording, and only removed after the server has confirmed it has it.
 * That is what makes "the app closed mid-meeting" recoverable.
 */

export type LocalRecording = {
  id: string;
  startedAt: number;
  timezone: string;
  mime: string;
  /** Set when recording stopped. Missing means still recording, or interrupted. */
  endedAt?: number;
  durationMs?: number;
  /** The server has been told this recording is complete. */
  finishSent?: boolean;
  /** Why uploading is paused, when it is (for example the monthly limit). */
  blocked?: "quota";
};

export type LocalChunk = {
  recordingId: string;
  segIdx: number;
  seq: number;
  data: ArrayBuffer;
  at: number;
};

export type LocalSegment = {
  recordingId: string;
  idx: number;
  mime: string;
  durationMs: number;
  bytes: number;
  /** Removed once uploaded, to give the space back. */
  data: ArrayBuffer | null;
  state: "pending" | "uploaded" | "rejected";
};

interface RecorderSchema extends DBSchema {
  recordings: { key: string; value: LocalRecording };
  chunks: { key: [string, number, number]; value: LocalChunk; indexes: { byRecording: string } };
  segments: { key: [string, number]; value: LocalSegment; indexes: { byRecording: string } };
}

export type RecorderStore = ReturnType<typeof createRecorderStore>;

export function createRecorderStore(name = "ideaguru-recorder") {
  let dbPromise: Promise<IDBPDatabase<RecorderSchema>> | undefined;
  const open = () =>
    (dbPromise ??= openDB<RecorderSchema>(name, 1, {
      upgrade(db) {
        db.createObjectStore("recordings", { keyPath: "id" });
        const chunks = db.createObjectStore("chunks", { keyPath: ["recordingId", "segIdx", "seq"] });
        chunks.createIndex("byRecording", "recordingId");
        const segments = db.createObjectStore("segments", { keyPath: ["recordingId", "idx"] });
        segments.createIndex("byRecording", "recordingId");
      },
    }));

  async function createRecording(recording: LocalRecording) {
    const db = await open();
    await db.put("recordings", recording);
  }

  async function appendChunk(chunk: LocalChunk) {
    const db = await open();
    await db.put("chunks", chunk);
  }

  /** Joins the chunks of one segment into a finished, uploadable segment. */
  async function sealSegment(recordingId: string, segIdx: number, mime: string, durationMs: number) {
    const db = await open();
    const tx = db.transaction(["chunks", "segments"], "readwrite");
    const range = IDBKeyRange.bound([recordingId, segIdx, 0], [recordingId, segIdx, Infinity]);
    const chunks = await tx.objectStore("chunks").getAll(range);
    if (chunks.length === 0) {
      await tx.done;
      return null;
    }
    chunks.sort((a, b) => a.seq - b.seq);
    const bytes = chunks.reduce((sum, chunk) => sum + chunk.data.byteLength, 0);
    const joined = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) {
      joined.set(new Uint8Array(chunk.data), offset);
      offset += chunk.data.byteLength;
    }
    const segment: LocalSegment = {
      recordingId,
      idx: segIdx,
      mime,
      durationMs,
      bytes,
      data: joined.buffer,
      state: "pending",
    };
    await tx.objectStore("segments").put(segment);
    await tx.objectStore("chunks").delete(range);
    await tx.done;
    return segment;
  }

  async function endRecording(id: string, endedAt: number, durationMs: number) {
    const db = await open();
    const recording = await db.get("recordings", id);
    if (!recording) return;
    await db.put("recordings", { ...recording, endedAt, durationMs });
  }

  async function updateRecording(id: string, patch: Partial<LocalRecording>) {
    const db = await open();
    const recording = await db.get("recordings", id);
    if (!recording) return;
    await db.put("recordings", { ...recording, ...patch });
  }

  async function listRecordings() {
    const db = await open();
    const all = await db.getAll("recordings");
    return all.sort((a, b) => a.startedAt - b.startedAt);
  }

  async function listSegments(recordingId: string) {
    const db = await open();
    const all = await db.getAllFromIndex("segments", "byRecording", recordingId);
    return all.sort((a, b) => a.idx - b.idx);
  }

  async function markSegment(recordingId: string, idx: number, state: "uploaded" | "rejected") {
    const db = await open();
    const segment = await db.get("segments", [recordingId, idx]);
    if (!segment) return;
    await db.put("segments", { ...segment, state, data: null });
  }

  async function deleteRecording(id: string) {
    const db = await open();
    const tx = db.transaction(["recordings", "chunks", "segments"], "readwrite");
    await tx.objectStore("recordings").delete(id);
    for (const storeName of ["chunks", "segments"] as const) {
      const keys = await tx.objectStore(storeName).index("byRecording").getAllKeys(id);
      for (const key of keys) await tx.objectStore(storeName).delete(key);
    }
    await tx.done;
  }

  /**
   * Finds recordings that were cut off (app closed, phone died) and turns what
   * was captured into normal, finished recordings. `activeId` is the one being
   * recorded right now, which must be left alone.
   */
  async function recoverInterrupted(activeId: string | null, chunkMs: number) {
    const db = await open();
    const recovered: string[] = [];
    for (const recording of await db.getAll("recordings")) {
      if (recording.endedAt !== undefined || recording.id === activeId) continue;
      const leftover = await db.getAllFromIndex("chunks", "byRecording", recording.id);
      const segIndexes = [...new Set(leftover.map((chunk) => chunk.segIdx))].sort((a, b) => a - b);
      for (const segIdx of segIndexes) {
        const count = leftover.filter((chunk) => chunk.segIdx === segIdx).length;
        await sealSegment(recording.id, segIdx, recording.mime, count * chunkMs);
      }
      const segments = await listSegments(recording.id);
      if (segments.length === 0) {
        await deleteRecording(recording.id);
        continue;
      }
      const durationMs = segments.reduce((sum, segment) => sum + segment.durationMs, 0);
      await endRecording(recording.id, recording.startedAt + durationMs, durationMs);
      recovered.push(recording.id);
    }
    return recovered;
  }

  /** How many recordings are still waiting to reach the server. */
  async function countUnsynced() {
    return (await listRecordings()).filter((recording) => recording.endedAt !== undefined).length;
  }

  return {
    createRecording,
    appendChunk,
    sealSegment,
    endRecording,
    updateRecording,
    listRecordings,
    listSegments,
    markSegment,
    deleteRecording,
    recoverInterrupted,
    countUnsynced,
  };
}
