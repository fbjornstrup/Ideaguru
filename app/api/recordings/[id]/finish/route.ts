import { getDb } from "@/db/client";
import { getRecording, markRecordingEnded } from "@/db/queries/recordings";
import { requireUserId } from "@/lib/auth/server";
import { HttpError, json, readJson, requireUuid, route } from "@/lib/server/http";

type Context = { params: Promise<{ id: string }> };

/** The device says: that was the last piece of this recording. */
export const POST = route(async (request: Request, context: Context) => {
  const userId = await requireUserId();
  const id = requireUuid((await context.params).id);
  const body = await readJson<{ segmentCount?: number; durationMs?: number }>(request);
  const segmentCount = Number(body.segmentCount);
  if (!Number.isInteger(segmentCount) || segmentCount < 1 || segmentCount > 600) {
    throw new HttpError(400, "bad_request", "Invalid segment count.");
  }
  const db = await getDb();
  const recording = await getRecording(db, userId, id);
  if (!recording) throw new HttpError(404, "gone", "Recording not found.");
  // Saying it twice is fine.
  if (recording.status === "receiving") {
    await markRecordingEnded(db, userId, id, {
      expectedSegments: segmentCount,
      durationMs: Math.max(0, Math.round(Number(body.durationMs) || 0)),
    });
  }
  return json({ ok: true });
});
