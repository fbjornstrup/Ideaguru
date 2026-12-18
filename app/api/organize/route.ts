import { getDb } from "@/db/client";
import { getLatestRun } from "@/db/queries/organize";
import { getAi } from "@/lib/ai";
import { requireUserId } from "@/lib/auth/server";
import { json, route } from "@/lib/server/http";
import { runOrganize } from "@/lib/server/organize";

export const maxDuration = 300;

/** The last run, so the app can offer "Undo". */
export const GET = route(async () => {
  const userId = await requireUserId();
  const run = await getLatestRun(await getDb(), userId);
  return json({
    run: run
      ? {
          id: run.id,
          summary: run.summary,
          filed: run.changes.moves.length,
          undone: run.undoneAt !== null,
          createdAt: run.createdAt,
          // Recent enough that the app should still offer "Undo" after a reload.
          recent: Date.now() - run.createdAt.getTime() < 10 * 60_000,
        }
      : null,
  });
});

/** The Organize button. */
export const POST = route(async () => {
  const userId = await requireUserId();
  const result = await runOrganize({ db: await getDb(), ai: getAi() }, userId);
  return json({ result });
});
