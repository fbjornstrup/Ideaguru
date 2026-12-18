import { getEntry } from "@/db/queries/entries";
import { getSegment } from "@/db/queries/recordings";
import { requireUserId } from "@/lib/auth/server";
import { getDeps } from "@/lib/server/deps";
import { HttpError, requireUuid, route } from "@/lib/server/http";

type Context = { params: Promise<{ id: string; idx: string }> };

/** Plays back one piece of the original audio. Only its owner can fetch it. */
export const GET = route(async (_request: Request, context: Context) => {
  const userId = await requireUserId();
  const params = await context.params;
  const { db, store } = await getDeps();
  const entry = await getEntry(db, userId, requireUuid(params.id));
  const idx = Number(params.idx);
  if (!entry?.recordingId || !Number.isInteger(idx)) throw new HttpError(404, "not_found", "Audio not found.");
  const segment = await getSegment(db, userId, entry.recordingId, idx);
  const audio = segment ? await store.get(segment.storagePath) : null;
  if (!segment || !audio) throw new HttpError(404, "not_found", "Audio not found.");
  return new Response(audio.data, {
    headers: {
      "content-type": segment.mime,
      "content-length": String(audio.data.byteLength),
      "cache-control": "private, max-age=3600",
    },
  });
});
