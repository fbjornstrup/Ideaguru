import OpenAI, { toFile } from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type { ResponseInput } from "openai/resources/responses/responses";
import { z } from "zod";
import { ENTRY_TYPES } from "@/db/schema";
import { otherNameForSameAudio } from "./audio-name";
import { MODELS } from "./models";
import {
  ORGANIZE_SYSTEM,
  UNDERSTAND_SYSTEM,
  chatSystem,
  formatSearchResults,
  organizeUserMessage,
  understandUserMessage,
} from "./prompts";
import type { AiProvider, ChatEvent, ChatSource } from "./types";

const UnderstandSchema = z.object({
  language: z.string().nullable().describe("ISO 639-1 code of the main spoken language, e.g. en or da"),
  entries: z.array(
    z.object({
      type: z.enum(ENTRY_TYPES),
      title: z.string(),
      summary: z.string(),
      body: z.string(),
      key_points: z.array(z.string()),
      action_items: z.array(z.object({ text: z.string(), owner: z.string().nullable() })),
      topic_hint: z.string().nullable(),
      reminders: z.array(z.object({ text: z.string(), due: z.string().nullable() })),
    }),
  ),
});

const OrganizeSchema = z.object({
  assignments: z.array(
    z.object({
      note_id: z.string(),
      folder_id: z.string().nullable(),
      new_folder: z
        .object({ name: z.string(), parent_id: z.string().nullable(), description: z.string() })
        .nullable(),
    }),
  ),
});

const MAX_CHAT_ROUNDS = 4;
const EMBED_BATCH = 96;

export function createOpenAiProvider(apiKey: string): AiProvider {
  const client = new OpenAI({ apiKey, maxRetries: 2, timeout: 120_000 });

  return {
    async transcribe(input) {
      const send = async (filename: string) => {
        const file = await toFile(Buffer.from(input.data), filename, { type: input.mime });
        const result = await client.audio.transcriptions.create({
          file,
          model: MODELS.transcribe,
          response_format: "json",
          // The tail of the previous part helps the model continue mid-sentence.
          ...(input.previousText ? { prompt: input.previousText.slice(-400) } : {}),
        });
        return result.text.trim();
      };
      try {
        return await send(input.filename);
      } catch (error) {
        // A refused iPhone recording gets one more try under its other file name.
        const other = otherNameForSameAudio(input.filename);
        if (!other || !(error instanceof OpenAI.APIError) || error.status !== 400) throw error;
        console.warn("[ai] transcription refused the file; trying again as", other);
        return await send(other);
      }
    },

    async understand(input) {
      const response = await client.responses.parse({
        model: MODELS.understand,
        instructions: UNDERSTAND_SYSTEM,
        input: understandUserMessage(input),
        text: { format: zodTextFormat(UnderstandSchema, "notes") },
      });
      const parsed = response.output_parsed;
      if (!parsed) throw new Error("The model returned no structured notes.");
      return {
        language: parsed.language,
        entries: parsed.entries.map((entry) => ({
          type: entry.type,
          title: entry.title,
          summary: entry.summary,
          body: entry.body,
          keyPoints: entry.key_points,
          actionItems: entry.action_items,
          topicHint: entry.topic_hint,
          reminders: entry.reminders,
        })),
      };
    },

    async embed(texts) {
      const vectors: number[][] = [];
      for (let index = 0; index < texts.length; index += EMBED_BATCH) {
        const batch = texts.slice(index, index + EMBED_BATCH);
        const result = await client.embeddings.create({ model: MODELS.embed, input: batch });
        for (const item of result.data) vectors.push(item.embedding);
      }
      return vectors;
    },

    async organize(input) {
      const response = await client.responses.parse({
        model: MODELS.organize,
        instructions: ORGANIZE_SYSTEM,
        input: organizeUserMessage(input),
        text: { format: zodTextFormat(OrganizeSchema, "filing") },
      });
      const parsed = response.output_parsed;
      if (!parsed) throw new Error("The model returned no filing plan.");
      return {
        assignments: parsed.assignments.map((assignment) => ({
          noteId: assignment.note_id,
          folderId: assignment.folder_id,
          newFolder: assignment.new_folder
            ? {
                name: assignment.new_folder.name,
                parentId: assignment.new_folder.parent_id,
                description: assignment.new_folder.description,
              }
            : null,
        })),
      };
    },

    async *chat(input): AsyncIterable<ChatEvent> {
      const sources = new Map<string, ChatSource>();
      let nextInput: ResponseInput = input.messages.map((message) => ({
        role: message.role,
        content: message.content,
      }));
      let previousResponseId: string | undefined;

      for (let round = 0; round < MAX_CHAT_ROUNDS; round++) {
        const stream = await client.responses.create({
          model: MODELS.chat,
          instructions: chatSystem(input.nowLocal),
          input: nextInput,
          previous_response_id: previousResponseId,
          stream: true,
          tools: [
            {
              type: "function",
              name: "search_notes",
              description:
                "Search the user's own voice notes by meaning. Returns the most relevant passages, numbered for citing.",
              strict: true,
              parameters: {
                type: "object",
                properties: {
                  query: { type: "string", description: "What to look for, in the user's own words." },
                },
                required: ["query"],
                additionalProperties: false,
              },
            },
          ],
        });

        const calls: { callId: string; query: string }[] = [];
        for await (const event of stream) {
          if (event.type === "response.output_text.delta") {
            yield { type: "text", delta: event.delta };
          } else if (event.type === "response.output_item.done" && event.item.type === "function_call") {
            let query = "";
            try {
              query = String((JSON.parse(event.item.arguments) as { query?: unknown }).query ?? "");
            } catch {
              // Leave the query empty; the search simply returns nothing.
            }
            calls.push({ callId: event.item.call_id, query });
          } else if (event.type === "response.completed") {
            previousResponseId = event.response.id;
          }
        }

        if (calls.length === 0) break;

        const outputs: ResponseInput = [];
        for (const call of calls) {
          const results = call.query ? await input.search(call.query) : [];
          for (const result of results) {
            sources.set(result.entryId, { n: result.n, entryId: result.entryId, title: result.title });
          }
          outputs.push({
            type: "function_call_output",
            call_id: call.callId,
            output: formatSearchResults(results),
          });
        }
        yield { type: "sources", sources: [...sources.values()].sort((a, b) => a.n - b.n) };
        nextInput = outputs;
      }

      yield { type: "done" };
    },
  };
}
