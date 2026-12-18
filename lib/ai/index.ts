import { createFakeProvider } from "./fake";
import { createOpenAiProvider } from "./openai";
import type { AiProvider } from "./types";

let cached: AiProvider | undefined;

/**
 * The real OpenAI connection whenever a key is configured. Without a key the
 * app refuses to run on a deployed site; only local development and tests fall
 * back to the offline stand-in.
 */
export function getAi(): AiProvider {
  if (cached) return cached;
  const apiKey = process.env.OPENAI_API_KEY;
  if (apiKey && process.env.IDEAGURU_AI !== "fake") {
    cached = createOpenAiProvider(apiKey);
  } else if (process.env.VERCEL) {
    throw new Error("OPENAI_API_KEY is not set for this deployment.");
  } else {
    cached = createFakeProvider();
  }
  return cached;
}
