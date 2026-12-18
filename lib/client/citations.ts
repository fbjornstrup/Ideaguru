export type Source = { n: number; entryId: string; title: string };
export type ShownSource = Source & { shown: number };
type Turn = { role: "user" | "assistant"; content: string; sources?: Source[] };

/**
 * The AI numbers every note it looks at, and a note keeps that number through
 * the conversation. On screen, the notes it actually cites are counted 1, 2, 3
 * in the order they first appear. Returns the cited notes by the AI's number.
 */
export function numberCitations(turns: Turn[]): Map<number, ShownSource> {
  const found = new Map<number, Source>();
  for (const turn of turns) for (const source of turn.sources ?? []) found.set(source.n, source);
  const cited = new Map<number, ShownSource>();
  for (const turn of turns) {
    if (turn.role !== "assistant") continue;
    for (const match of turn.content.matchAll(/\[(\d+)\]/g)) {
      const source = found.get(Number(match[1]));
      if (source && !cited.has(source.n)) cited.set(source.n, { ...source, shown: cited.size + 1 });
    }
  }
  return cited;
}

/** What the server needs to keep the numbering going: every note found so far. */
export function knownSources(turns: Turn[]): { n: number; entryId: string }[] {
  const byEntry = new Map<string, number>();
  for (const turn of turns) for (const source of turn.sources ?? []) byEntry.set(source.entryId, source.n);
  return [...byEntry].map(([entryId, n]) => ({ n, entryId }));
}
