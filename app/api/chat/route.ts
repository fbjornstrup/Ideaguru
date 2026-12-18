import { getDb } from "@/db/client";
import { getProfile } from "@/db/queries/usage";
import { getAi } from "@/lib/ai";
import type { ChatMessage } from "@/lib/ai/types";
import { requireUserId } from "@/lib/auth/server";
import { HttpError, readJson, route } from "@/lib/server/http";
import { streamChat } from "@/lib/server/chat";

export const maxDuration = 300;

export const POST = route(async (request: Request) => {
  const userId = await requireUserId();
  const body = await readJson<{ messages?: unknown }>(request);
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw new HttpError(400, "bad_request", "No question was sent.");
  }
  const messages: ChatMessage[] = body.messages
    .filter((message): message is ChatMessage =>
      typeof message === "object" && message !== null &&
      (message.role === "user" || message.role === "assistant") && typeof message.content === "string")
    .map((message) => ({ role: message.role, content: message.content }));
  if (messages.at(-1)?.role !== "user") throw new HttpError(400, "bad_request", "No question was sent.");

  const db = await getDb();
  const timezone = (await getProfile(db, userId))?.timezone ?? "UTC";
  return new Response(streamChat({ db, ai: getAi() }, userId, messages, timezone), {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
  });
});
