import { describe, expect, it } from "vitest";
import { knownSources, numberCitations } from "@/lib/client/citations";

const steel = { n: 1, entryId: "steel", title: "Nordic Steel" };
const other = { n: 2, entryId: "other", title: "Something else" };
const peter = { n: 3, entryId: "peter", title: "Call Peter" };

describe("numbers next to chat answers", () => {
  it("counts cited notes 1, 2, 3 in the order they appear, skipping notes that were only looked at", () => {
    const shown = numberCitations([
      { role: "user", content: "What did we agree?" },
      { role: "assistant", content: "A discount. [1]", sources: [steel] },
      { role: "user", content: "And tomorrow?" },
      { role: "assistant", content: "Call Peter. [3]", sources: [other, peter] },
    ]);
    expect(shown.get(1)?.shown).toBe(1);
    expect(shown.get(3)?.shown).toBe(2);
    expect(shown.has(2)).toBe(false);
  });

  it("keeps a note's number when a later answer cites it again", () => {
    const shown = numberCitations([
      { role: "assistant", content: "A discount. [1]", sources: [steel] },
      { role: "assistant", content: "Call Peter. [3]", sources: [other, peter] },
      { role: "assistant", content: "Maria sends it. [1]", sources: [steel] },
    ]);
    expect([...shown.values()].map((source) => [source.title, source.shown])).toEqual([
      ["Nordic Steel", 1],
      ["Call Peter", 2],
    ]);
  });

  it("ignores numbers that match no note, and anything in the user's own words", () => {
    const shown = numberCitations([
      { role: "user", content: "See item [1] on my list" },
      { role: "assistant", content: "Nothing found [7].", sources: [] },
    ]);
    expect(shown.size).toBe(0);
  });

  it("tells the server every note found so far, cited or not", () => {
    expect(
      knownSources([
        { role: "assistant", content: "A discount. [1]", sources: [steel] },
        { role: "assistant", content: "Call Peter. [3]", sources: [other, peter, steel] },
      ]),
    ).toEqual([
      { n: 1, entryId: "steel" },
      { n: 2, entryId: "other" },
      { n: 3, entryId: "peter" },
    ]);
  });
});
