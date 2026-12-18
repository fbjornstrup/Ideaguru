import { requireUserId } from "@/lib/auth/server";
import { getDeps } from "@/lib/server/deps";
import { json, requireUuid, route } from "@/lib/server/http";
import { processRecording } from "@/lib/server/pipeline";

type Context = { params: Promise<{ id: string }> };

export const maxDuration = 300;

/** Transcribe what has arrived, and finish the recording if everything is in. */
export const POST = route(async (_request: Request, context: Context) => {
  const userId = await requireUserId();
  const id = requireUuid((await context.params).id);
  const status = await processRecording(await getDeps(), userId, id);
  return json({ status });
});
