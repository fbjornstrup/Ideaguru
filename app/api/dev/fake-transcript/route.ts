import { AUTH_MODE } from "@/lib/auth/mode";
import { clearFakeTranscripts, queueFakeTranscript } from "@/lib/ai/fake";
import { HttpError, json, readJson, route } from "@/lib/server/http";

function assertTestOnly() {
  if (AUTH_MODE !== "dev" || process.env.VERCEL) throw new HttpError(404, "not_found", "Not found.");
}

/** Automated tests only: decide what the next recording "says". */
export const POST = route(async (request: Request) => {
  assertTestOnly();
  const body = await readJson<{ text?: unknown }>(request);
  if (typeof body.text !== "string") throw new HttpError(400, "bad_request", "Missing text.");
  queueFakeTranscript(body.text);
  return json({ ok: true });
});

/** Automated tests only: forget anything a previous test lined up. */
export const DELETE = route(async () => {
  assertTestOnly();
  clearFakeTranscripts();
  return json({ ok: true });
});
