import { cookies } from "next/headers";
import { AUTH_MODE, DEV_USER_COOKIE } from "@/lib/auth/mode";
import { HttpError, json, readJson, route } from "@/lib/server/http";

/** Local development only: pick which test user you are. Does not exist on a deployed site. */
export const POST = route(async (request: Request) => {
  if (AUTH_MODE !== "dev" || process.env.VERCEL) throw new HttpError(404, "not_found", "Not found.");
  const body = await readJson<{ user?: unknown }>(request);
  const store = await cookies();
  if (typeof body.user === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(body.user)) {
    store.set(DEV_USER_COOKIE, body.user, { httpOnly: true, sameSite: "lax", path: "/" });
  } else {
    store.delete(DEV_USER_COOKIE);
  }
  return json({ ok: true });
});
