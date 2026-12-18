import { getDb } from "@/db/client";
import { listEntries } from "@/db/queries/entries";
import { requireUserId } from "@/lib/auth/server";
import { json, requireUuid, route } from "@/lib/server/http";

export const GET = route(async (request: Request) => {
  const userId = await requireUserId();
  const url = new URL(request.url);
  const folderParam = url.searchParams.get("folder");
  const folder = !folderParam || folderParam === "all" ? null : folderParam === "inbox" ? "inbox" : requireUuid(folderParam, "folder");
  const entries = await listEntries(await getDb(), userId, {
    folder,
    query: url.searchParams.get("q") ?? undefined,
  });
  return json({ entries });
});
