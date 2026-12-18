import { getDb } from "@/db/client";
import { exportAccount } from "@/db/queries/account";
import { requireUserId } from "@/lib/auth/server";
import { route } from "@/lib/server/http";

/** Everything the user has stored, as a downloadable file. */
export const GET = route(async () => {
  const userId = await requireUserId();
  const data = await exportAccount(await getDb(), userId);
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="ideaguru-export-${data.exportedAt.slice(0, 10)}.json"`,
      "cache-control": "no-store",
    },
  });
});
