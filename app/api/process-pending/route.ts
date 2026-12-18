import { requireUserId } from "@/lib/auth/server";
import { getDeps } from "@/lib/server/deps";
import { json, route } from "@/lib/server/http";
import { processPending } from "@/lib/server/pipeline";

export const maxDuration = 300;

/** Called when the app opens: pick up anything that got stuck. */
export const POST = route(async () => {
  const userId = await requireUserId();
  return json(await processPending(await getDeps(), userId));
});
