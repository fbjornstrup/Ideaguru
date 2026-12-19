import { describe, expect, it } from "vitest";
import { otherNameForSameAudio } from "@/lib/ai/audio-name";

describe("the second name of an iPhone recording", () => {
  it("swaps .mp4 and .m4a", () => {
    expect(otherNameForSameAudio("part-0.mp4")).toBe("part-0.m4a");
    expect(otherNameForSameAudio("part-12.m4a")).toBe("part-12.mp4");
    expect(otherNameForSameAudio("PART.MP4")).toBe("PART.m4a");
  });

  it("has nothing to offer for other formats", () => {
    expect(otherNameForSameAudio("part-0.webm")).toBeUndefined();
    expect(otherNameForSameAudio("part-0.wav")).toBeUndefined();
    expect(otherNameForSameAudio("mp4")).toBeUndefined();
  });
});
