import { listUsersWithUnfinishedRecordings } from "@/db/queries/recordings";
import { getDeps } from "@/lib/server/deps";
import { HttpError, json, route } from "@/lib/server/http";
import { processPending } from "@/lib/server/pipeline";

export const maxDuration = 300;

/**
 * Runs once a day on Vercel. Finishes recordings whose owner never reopened
 * the app. Only Vercel's scheduler, which knows CRON_SECRET, may call it.
 */
export const GET = route(async (request: Request) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    throw new HttpError(401, "unauthorized", "Not allowed.");
  }
  const deps = await getDeps();
  const startedAt = Date.now();
  let users = 0;
  let ready = 0;
  for (const userId of await listUsersWithUnfinishedRecordings(deps.db)) {
    if (Date.now() - startedAt > 240_000) break; // leave the rest for tomorrow
    users += 1;
    ready += (await processPending(deps, userId)).ready;
  }
  return json({ users, ready });
});
