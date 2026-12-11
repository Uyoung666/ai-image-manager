import { describe, expect, it } from "vitest";
import { parseVideoRange } from "@/services/video-range";
import { formatVideoDuration } from "@/types/media";

describe("video byte ranges", () => {
  it("supports bounded, open-ended, and suffix ranges", () => {
    expect(parseVideoRange("bytes=10-20", 100)).toEqual({ start: 10, end: 20 });
    expect(parseVideoRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
    expect(parseVideoRange("bytes=-20", 100)).toEqual({ start: 80, end: 99 });
    expect(parseVideoRange("bytes=90-1000", 100)).toEqual({
      start: 90,
      end: 99,
    });
    expect(parseVideoRange("bytes=-1000", 100)).toEqual({ start: 0, end: 99 });
  });

  it("rejects invalid and unsatisfiable ranges", () => {
    for (const range of [
      "bytes=-",
      "bytes=-0",
      "bytes=100-",
      "bytes=15-2",
      "bytes=0-2,4-5",
      "bytes=9007199254740993-",
      "other=0-1",
    ]) {
      expect(parseVideoRange(range, 100)).toBeNull();
    }
    expect(parseVideoRange("bytes=0-", 0)).toBeNull();
  });

  it("formats short and hour-long video durations", () => {
    expect(formatVideoDuration(26_099)).toBe("00:26");
    expect(formatVideoDuration(5_136_000)).toBe("1:25:36");
  });
});
