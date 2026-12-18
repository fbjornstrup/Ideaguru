import type { Db } from "@/db/client";
import { searchEntries } from "@/db/queries/entries";
import type { AiProvider, ChatEvent, ChatMessage, ChatSearchResult } from "@/lib/ai/types";
import { toLocalString, weekdayIn } from "@/lib/time";

const MAX_HISTORY = 20;
const MAX_MESSAGE_CHARS = 4000;

/**
 * Answers a question from the user's own notes and streams the reply as one
 * JSON event per line. Every search is locked to the asking user.
 */
export function streamChat(
  deps: { db: Db; ai: AiProvider },
  userId: string,
  messages: ChatMessage[],
  timezone: string,
  /** Numbers already given to notes earlier in this conversation, so a note keeps its number. */
  known: { n: number; entryId: string }[] = [],
): ReadableStream<Uint8Array> {
  const history = messages
    .filter((message) => (message.role === "user" || message.role === "assistant") && message.content.trim())
    .slice(-MAX_HISTORY)
    .map((message) => ({ role: message.role, content: message.content.slice(0, MAX_MESSAGE_CHARS) }));

  // Each note keeps one citation number for the whole conversation. The numbers
  // only label search results, and every search is locked to this user, so an
  // id sent in `known` can never bring in someone else's note.
  const numbers = new Map<string, number>();
  const taken = new Set<number>();
  for (const { n, entryId } of known) {
    if (numbers.has(entryId) || taken.has(n)) continue;
    numbers.set(entryId, n);
    taken.add(n);
  }
  let next = Math.max(0, ...taken) + 1;
  const search = async (query: string): Promise<ChatSearchResult[]> => {
    const [embedding] = await deps.ai.embed([query]);
    const hits = await searchEntries(deps.db, userId, embedding, 6);
    return hits.map((hit) => {
      if (!numbers.has(hit.entryId)) numbers.set(hit.entryId, next++);
      return {
        n: numbers.get(hit.entryId)!,
        entryId: hit.entryId,
        title: hit.title,
        type: hit.type,
        date: toLocalString(hit.occurredAt, timezone).slice(0, 10),
        content: hit.content,
      };
    });
  };

  const now = new Date();
  const nowLocal = `${weekdayIn(now, timezone)} ${toLocalString(now, timezone)}`;
  const encoder = new TextEncoder();

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: ChatEvent) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      try {
        for await (const event of deps.ai.chat({ messages: history, nowLocal, search })) send(event);
      } catch (error) {
        console.error("[chat] failed", error);
        send({ type: "error", message: "The answer could not be completed. Please try again." });
        send({ type: "done" });
      } finally {
        controller.close();
      }
    },
  });
}
