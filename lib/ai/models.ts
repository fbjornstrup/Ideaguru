/**
 * Every model name the app uses, in one place. Each can be changed with an
 * environment variable, so a model being renamed or retired is a settings
 * change and not a code change.
 */
export const MODELS = {
  /** Speech to text. */
  transcribe: process.env.OPENAI_TRANSCRIBE_MODEL ?? "gpt-transcribe",
  /** Fast model: titles, summaries, types and reminders for each recording. */
  understand: process.env.OPENAI_UNDERSTAND_MODEL ?? "gpt-6.1-terra",
  /** Stronger model: sorting notes into folders. */
  organize: process.env.OPENAI_ORGANIZE_MODEL ?? "gpt-6.2-sol",
  /** Stronger model: answering questions about your notes. */
  chat: process.env.OPENAI_CHAT_MODEL ?? "gpt-6.2-sol",
  /** Turns text into numbers for meaning-based search. Must output 1536 dimensions. */
  embed: process.env.OPENAI_EMBED_MODEL ?? "text-embedding-3-small",
} as const;
