import { getEntry } from "@/db/queries/entries";
import { getSegment } from "@/db/queries/recordings";
import { requireUserId } from "@/lib/auth/server";
import { getDeps } from "@/lib/server/deps";
import { HttpError, requireUuid, route } from "@/lib/server/http";
import { parseRange } from "@/lib/server/range";

type Context = { params: Promise<{ id: string; idx: string }> };

/** Plays back one piece of the original audio. Only its owner can fetch it. */
export const GET = route(async (request: Request, context: Context) => {
  const userId = await requireUserId();
  const params = await context.params;
  const { db, store } = await getDeps();
  const entry = await getEntry(db, userId, requireUuid(params.id));
  const idx = Number(params.idx);
  if (!entry?.recordingId || !Number.isInteger(idx)) throw new HttpError(404, "not_found", "Audio not found.");
  const segment = await getSegment(db, userId, entry.recordingId, idx);
  const audio = segment ? await store.get(segment.storagePath) : null;
  if (!segment || !audio) throw new HttpError(404, "not_found", "Audio not found.");

  const size = audio.data.byteLength;
  const headers = {
    "content-type": segment.mime,
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=3600",
  };
  const range = parseRange(request.headers.get("range"), size);
  if (range === "invalid") {
    return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
  }
  if (range === "whole") {
    return new Response(audio.data, { headers: { ...headers, "content-length": String(size) } });
  }
  return new Response(audio.data.slice(range.start, range.end + 1), {
    status: 206,
    headers: {
      ...headers,
      "content-length": String(range.end - range.start + 1),
      "content-range": `bytes ${range.start}-${range.end}/${size}`,
    },
  });
});
