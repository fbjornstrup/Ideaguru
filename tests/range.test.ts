import { describe, expect, it } from "vitest";
import { parseRange } from "@/lib/server/range";

describe("asking for part of an audio file", () => {
  it("sends the whole file when no part is asked for", () => {
    expect(parseRange(null, 1000)).toBe("whole");
    expect(parseRange("", 1000)).toBe("whole");
  });

  it("reads a first and last byte", () => {
    expect(parseRange("bytes=0-1", 1000)).toEqual({ start: 0, end: 1 });
    expect(parseRange("bytes=200-499", 1000)).toEqual({ start: 200, end: 499 });
  });

  it("reads an open end as the rest of the file", () => {
    expect(parseRange("bytes=0-", 1000)).toEqual({ start: 0, end: 999 });
    expect(parseRange("bytes=900-", 1000)).toEqual({ start: 900, end: 999 });
  });

  it("stops at the end of the file when asked for more", () => {
    expect(parseRange("bytes=900-5000", 1000)).toEqual({ start: 900, end: 999 });
  });

  it("reads the last bytes of the file", () => {
    expect(parseRange("bytes=-100", 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange("bytes=-5000", 1000)).toEqual({ start: 0, end: 999 });
  });

  it("refuses a part that lies outside the file", () => {
    expect(parseRange("bytes=1000-", 1000)).toBe("invalid");
    expect(parseRange("bytes=500-100", 1000)).toBe("invalid");
    expect(parseRange("bytes=-0", 1000)).toBe("invalid");
    expect(parseRange("bytes=0-", 0)).toBe("invalid");
  });

  it("falls back to the whole file for requests it does not understand", () => {
    expect(parseRange("bytes=0-10,20-30", 1000)).toBe("whole");
    expect(parseRange("items=0-10", 1000)).toBe("whole");
    expect(parseRange("bytes=-", 1000)).toBe("whole");
    expect(parseRange("bytes=abc-", 1000)).toBe("whole");
  });
});
