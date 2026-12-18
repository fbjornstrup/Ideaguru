import { getDb } from "@/db/client";
import { getAi } from "@/lib/ai";
import { getAudioStore } from "@/lib/storage";
import type { PipelineDeps } from "./pipeline";

export async function getDeps(): Promise<PipelineDeps> {
  return { db: await getDb(), ai: getAi(), store: getAudioStore() };
}
