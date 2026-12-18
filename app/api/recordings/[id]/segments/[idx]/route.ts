import { requireUserId } from "@/lib/auth/server";
import { getDeps } from "@/lib/server/deps";
import { HttpError, json, requireUuid, route } from "@/lib/server/http";
import { MAX_SEGMENT_BYTES } from "@/lib/server/limits";
import { ingestSegment } from "@/lib/server/pipeline";

type Context = { params: Promise<{ id: string; idx: string }> };

/** Receives one piece of a recording. The audio is the raw request body. */
export const PUT = route(async (request: Request, context: Context) => {
  const userId = await requireUserId();
  const params = await context.params;
  const recordingId = requireUuid(params.id);
  const idx = Number(params.idx);

  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_SEGMENT_BYTES) throw new HttpError(413, "too_large", "This piece of audio is too large.");
  const data = await request.arrayBuffer();

  const result = await ingestSegment(await getDeps(), userId, {
    recordingId,
    idx,
    data,
    mime: request.headers.get("content-type") ?? "",
    durationMs: Number(request.headers.get("x-duration-ms") ?? 0) || 0,
    startedAt: new Date(Number(request.headers.get("x-started-at") ?? NaN)),
    timezone: request.headers.get("x-timezone") ?? "UTC",
  });
  return json({ ok: true, created: result.created });
});
