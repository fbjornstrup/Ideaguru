import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { HOLD_MS, initialButtonState, transition, type ButtonEvent } from "@/lib/recorder/machine";
import { createRecorderStore, type LocalRecording } from "@/lib/recorder/store";
import { createUploader, type RecorderApi, type UploadResult } from "@/lib/recorder/uploader";

function play(events: ButtonEvent[]) {
  let state = initialButtonState;
  const effects: string[] = [];
  for (const event of events) {
    const next = transition(state, event);
    state = next.state;
    if (next.effect) effects.push(next.effect);
  }
  return { state: state.name, effects };
}

describe("the button", () => {
  it("hold: records while held and stops on release", () => {
    const result = play([
      { type: "press", at: 0 },
      { type: "started", at: 80 },
      { type: "release", at: 80 + HOLD_MS + 2000 },
    ]);
    expect(result).toEqual({ state: "idle", effects: ["start", "stop"] });
  });

  it("tap: keeps recording after a quick tap, stops on the next tap", () => {
    const tapped = play([
      { type: "press", at: 0 },
      { type: "started", at: 60 },
      { type: "release", at: 150 },
    ]);
    expect(tapped).toEqual({ state: "latched", effects: ["start"] });

    const stopped = play([
      { type: "press", at: 0 },
      { type: "started", at: 60 },
      { type: "release", at: 150 },
      { type: "press", at: 9000 },
      { type: "release", at: 9100 },
    ]);
    expect(stopped).toEqual({ state: "idle", effects: ["start", "stop"] });
  });

  it("treats a release exactly at the threshold as a hold, just under as a tap", () => {
    const at = (releaseAt: number) =>
      play([
        { type: "press", at: 0 },
        { type: "started", at: 0 },
        { type: "release", at: releaseAt },
      ]).state;
    expect(at(HOLD_MS)).toBe("idle");
    expect(at(HOLD_MS - 1)).toBe("latched");
  });

  it("measures the hold from when the microphone is live, not from the press", () => {
    // The microphone took 700 ms to start; the finger lifted 100 ms after that.
    const result = play([
      { type: "press", at: 0 },
      { type: "started", at: 700 },
      { type: "release", at: 800 },
    ]);
    expect(result).toEqual({ state: "latched", effects: ["start"] });
  });

  it("first use: a long permission dialog does not end the recording", () => {
    // Finger lifted while the dialog was open, before the microphone was live.
    const result = play([
      { type: "press", at: 0 },
      { type: "release", at: 4000 },
      { type: "started", at: 4200 },
    ]);
    expect(result).toEqual({ state: "latched", effects: ["start"] });
  });

  it("never loses a recording when the finger is lost", () => {
    const result = play([
      { type: "press", at: 0 },
      { type: "started", at: 50 },
      { type: "cancel" },
    ]);
    expect(result).toEqual({ state: "latched", effects: ["start"] });
  });

  it("returns to idle when the recording ends by itself", () => {
    expect(play([{ type: "press", at: 0 }, { type: "ended" }]).state).toBe("idle");
    expect(
      play([
        { type: "press", at: 0 },
        { type: "started", at: 10 },
        { type: "release", at: 20 },
        { type: "ended" },
      ]).state,
    ).toBe("idle");
  });

  it("ignores stray releases while idle", () => {
    expect(play([{ type: "release", at: 5 }, { type: "cancel" }])).toEqual({ state: "idle", effects: [] });
  });
});

let storeCounter = 0;
const newStore = () => createRecorderStore(`test-${storeCounter++}`);

const bytes = (...values: number[]) => new Uint8Array(values).buffer;

function recording(id: string, overrides: Partial<LocalRecording> = {}): LocalRecording {
  return { id, startedAt: 1000, timezone: "UTC", mime: "audio/webm", ...overrides };
}

/** Records two chunks into segment 0 and seals it. */
async function addSegment(store: ReturnType<typeof newStore>, id: string, idx: number) {
  await store.appendChunk({ recordingId: id, segIdx: idx, seq: 0, data: bytes(1, 2), at: 0 });
  await store.appendChunk({ recordingId: id, segIdx: idx, seq: 1, data: bytes(3), at: 1 });
  return store.sealSegment(id, idx, "audio/webm", 2000);
}

describe("local recording store", () => {
  it("joins chunks in order into one segment", async () => {
    const store = newStore();
    await store.createRecording(recording("r1"));
    // Written out of order on purpose.
    await store.appendChunk({ recordingId: "r1", segIdx: 0, seq: 1, data: bytes(3, 4), at: 1 });
    await store.appendChunk({ recordingId: "r1", segIdx: 0, seq: 0, data: bytes(1, 2), at: 0 });
    await store.appendChunk({ recordingId: "r1", segIdx: 1, seq: 0, data: bytes(9), at: 2 });

    const segment = await store.sealSegment("r1", 0, "audio/webm", 2000);
    expect([...new Uint8Array(segment!.data!)]).toEqual([1, 2, 3, 4]);
    expect(segment!.bytes).toBe(4);
    // The other segment's chunk is untouched.
    const other = await store.sealSegment("r1", 1, "audio/webm", 1000);
    expect([...new Uint8Array(other!.data!)]).toEqual([9]);
  });

  it("recovers a recording that was cut off mid-way", async () => {
    const store = newStore();
    await store.createRecording(recording("cut"));
    await addSegment(store, "cut", 0);
    // Segment 1 was still being written when the app died: 3 loose chunks.
    for (let seq = 0; seq < 3; seq++) {
      await store.appendChunk({ recordingId: "cut", segIdx: 1, seq, data: bytes(seq), at: seq });
    }
    // A recording with nothing captured should simply disappear.
    await store.createRecording(recording("empty"));
    // The one being recorded right now must not be touched.
    await store.createRecording(recording("active"));
    await store.appendChunk({ recordingId: "active", segIdx: 0, seq: 0, data: bytes(7), at: 0 });

    const recovered = await store.recoverInterrupted("active", 1000);
    expect(recovered).toEqual(["cut"]);

    const all = await store.listRecordings();
    expect(all.map((item) => item.id).sort()).toEqual(["active", "cut"]);
    const cut = all.find((item) => item.id === "cut")!;
    expect(cut.durationMs).toBe(2000 + 3000);
    expect(cut.endedAt).toBe(1000 + 5000);
    expect((await store.listSegments("cut")).map((segment) => segment.idx)).toEqual([0, 1]);
    expect(await store.listSegments("active")).toHaveLength(0);
  });
});

type Call = { kind: "upload" | "finish" | "process"; id: string; idx?: number; segmentCount?: number };

function fakeApi(behaviour: { upload?: () => UploadResult | Promise<UploadResult>; finish?: () => UploadResult } = {}) {
  const calls: Call[] = [];
  const api: RecorderApi = {
    async uploadSegment(rec, segment) {
      calls.push({ kind: "upload", id: rec.id, idx: segment.idx });
      return behaviour.upload ? behaviour.upload() : "ok";
    },
    async finish(id, input) {
      calls.push({ kind: "finish", id, segmentCount: input.segmentCount });
      return behaviour.finish ? behaviour.finish() : "ok";
    },
    process(id) {
      calls.push({ kind: "process", id });
    },
  };
  return { api, calls };
}

describe("uploader", () => {
  it("uploads every segment, tells the server it is done, then frees the device", async () => {
    const store = newStore();
    await store.createRecording(recording("r1"));
    await addSegment(store, "r1", 0);
    await addSegment(store, "r1", 1);
    await store.endRecording("r1", 5000, 4000);
    const { api, calls } = fakeApi();
    const delivered: string[] = [];
    const uploader = createUploader({ store, api, onDelivered: (id) => delivered.push(id) });

    await uploader.kick();

    expect(calls.filter((call) => call.kind === "upload").map((call) => call.idx)).toEqual([0, 1]);
    expect(calls.find((call) => call.kind === "finish")).toMatchObject({ id: "r1", segmentCount: 2 });
    expect(delivered).toEqual(["r1"]);
    expect(await store.listRecordings()).toHaveLength(0);
  });

  it("uploads finished segments while the recording is still running, without ending it", async () => {
    const store = newStore();
    await store.createRecording(recording("live"));
    await addSegment(store, "live", 0);
    const { api, calls } = fakeApi();
    const uploader = createUploader({ store, api });

    await uploader.kick();

    expect(calls.some((call) => call.kind === "upload")).toBe(true);
    expect(calls.some((call) => call.kind === "finish")).toBe(false);
    expect(await store.listRecordings()).toHaveLength(1);
    // The audio is dropped from the device once the server has it.
    expect((await store.listSegments("live"))[0]).toMatchObject({ state: "uploaded", data: null });
  });

  it("keeps the recording and retries when offline, then delivers it", async () => {
    const store = newStore();
    await store.createRecording(recording("r1"));
    await addSegment(store, "r1", 0);
    await store.endRecording("r1", 5000, 2000);

    let online = false;
    const { api, calls } = fakeApi({
      upload: () => {
        if (!online) throw new TypeError("Failed to fetch");
        return "ok";
      },
    });
    const retries: (() => void)[] = [];
    const statuses: number[] = [];
    const uploader = createUploader({
      store,
      api,
      schedule: (callback) => retries.push(callback),
      onStatus: (status) => statuses.push(status.unsynced),
    });

    await uploader.kick();
    expect(await store.listRecordings()).toHaveLength(1);
    expect(retries).toHaveLength(1);
    expect(statuses.at(-1)).toBe(1);

    online = true;
    retries[0]();
    await uploader.kick();
    expect(await store.listRecordings()).toHaveLength(0);
    expect(statuses.at(-1)).toBe(0);
    // The segment was not uploaded twice.
    expect(calls.filter((call) => call.kind === "upload")).toHaveLength(2); // one failed, one succeeded
  });

  it("does not re-upload segments that already arrived", async () => {
    const store = newStore();
    await store.createRecording(recording("r1"));
    await addSegment(store, "r1", 0);
    await addSegment(store, "r1", 1);
    await store.endRecording("r1", 5000, 4000);

    let attempt = 0;
    const { api, calls } = fakeApi({
      upload: () => {
        attempt += 1;
        if (attempt === 2) throw new TypeError("Failed to fetch");
        return "ok";
      },
    });
    const uploader = createUploader({ store, api, schedule: () => undefined });
    await uploader.kick();
    await uploader.kick();

    const uploads = calls.filter((call) => call.kind === "upload").map((call) => call.idx);
    expect(uploads).toEqual([0, 1, 1]);
    expect(await store.listRecordings()).toHaveLength(0);
  });

  it("holds the recording on the device when the monthly limit is reached", async () => {
    const store = newStore();
    await store.createRecording(recording("r1"));
    await addSegment(store, "r1", 0);
    await store.endRecording("r1", 5000, 2000);
    const { api } = fakeApi({ upload: () => "quota" });
    let blocked: string | null = null;
    const uploader = createUploader({ store, api, onStatus: (status) => (blocked = status.blocked) });

    await uploader.kick();

    expect(blocked).toBe("quota");
    const [kept] = await store.listRecordings();
    expect(kept.blocked).toBe("quota");
    expect((await store.listSegments("r1"))[0].data).not.toBeNull();
  });

  it("pauses and reports when the user is signed out, without losing anything", async () => {
    const store = newStore();
    await store.createRecording(recording("r1"));
    await addSegment(store, "r1", 0);
    await store.endRecording("r1", 5000, 2000);
    const { api } = fakeApi({ upload: () => "unauthorized" });
    let needsSignIn = false;
    const uploader = createUploader({ store, api, onStatus: (status) => (needsSignIn = status.needsSignIn) });

    await uploader.kick();

    expect(needsSignIn).toBe(true);
    expect((await store.listSegments("r1"))[0].state).toBe("pending");
  });

  it("skips a segment the server refuses and still delivers the rest", async () => {
    const store = newStore();
    await store.createRecording(recording("r1"));
    await addSegment(store, "r1", 0);
    await addSegment(store, "r1", 1);
    await store.endRecording("r1", 5000, 4000);
    let first = true;
    const { api, calls } = fakeApi({
      upload: () => {
        if (first) {
          first = false;
          return "rejected";
        }
        return "ok";
      },
    });
    const uploader = createUploader({ store, api });
    await uploader.kick();

    expect(calls.find((call) => call.kind === "finish")).toMatchObject({ segmentCount: 1 });
    expect(await store.listRecordings()).toHaveLength(0);
  });
});
