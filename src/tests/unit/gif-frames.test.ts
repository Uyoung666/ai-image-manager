import sharp from "sharp";
import { expect, it } from "vitest";
import { gifFrameAt, readGifTimeline } from "@/utils/gif-timeline";
import {
  gifCoverPage,
  gifEmbeddingDecoders,
  gifMetadata,
  gifSamplePages,
} from "../../../scripts/gif-frames.mjs";

async function makeAnimation() {
  return await sharp(
    Buffer.from([0, 0, 0, 0, 255, 0, 0, 255, 0, 0, 255, 255]),
    { raw: { width: 1, height: 3, channels: 4, pageHeight: 1 } }
  )
    .gif({ delay: [100, 600, 300], loop: 0 })
    .toBuffer();
}

it("chooses a poster after a transparent first frame and extracts GIF metadata", async () => {
  const input = await makeAnimation();
  const metadata = await sharp(input).metadata();
  expect(gifMetadata(metadata)).toEqual({
    animationFrameCount: 3,
    animationDurationMs: 1000,
    animationLoopCount: 0,
  });
  expect(await gifCoverPage(input, metadata)).toBe(1);
  expect(gifSamplePages(3, [100, 600, 300])).toEqual([1, 2]);
  const frames = await gifEmbeddingDecoders(input, metadata);
  expect(frames).toHaveLength(2);
  expect(
    await Promise.all(
      (frames ?? []).map(async (frame) =>
        Array.from(await frame.raw().toBuffer())
      )
    )
  ).toEqual([
    [255, 0, 0],
    [0, 0, 255],
  ]);
});

it("finds seek frames by elapsed time and rejects truncated data", async () => {
  const input = await makeAnimation();
  const timeline = readGifTimeline(input);
  expect(timeline).toEqual([100, 700, 1000]);
  expect(
    [0, 99, 100, 699, 700, 1000].map((time) => gifFrameAt(timeline, time))
  ).toEqual([0, 0, 1, 1, 2, 2]);
  expect(() => readGifTimeline(input.subarray(0, input.length - 2))).toThrow();
});

it.each([
  0, 255,
])("avoids a blank first page (%i) for static output", async (value) => {
  const bytes = await sharp(
    Buffer.from([value, value, value, 255, 0, 190, 0, 255]),
    { raw: { width: 1, height: 2, pageHeight: 1, channels: 4 } }
  )
    .gif({ delay: [100, 100] })
    .toBuffer();
  const metadata = await sharp(bytes).metadata();
  const page = await gifCoverPage(bytes, metadata);
  expect(page).toBe(1);
  expect(
    Array.from(await sharp(bytes, { page }).removeAlpha().raw().toBuffer())
  ).toEqual([0, 190, 0]);
  await expect(
    gifCoverPage(bytes, { ...metadata, width: 20_000_000 })
  ).rejects.toThrow("GIF_FRAME_LIMIT");
});
