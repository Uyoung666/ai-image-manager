import fs from "node:fs/promises";
import sharp from "sharp";
import { gifEmbeddingDecoders } from "./gif-frames.mjs";
import { isHeifInput } from "./heif-decoder.mjs";
import { resolveHeifResult } from "./heif-input.mjs";
import {
  describeHeifModelCache,
  readHeifModelCache,
  writeHeifModelCache,
} from "./heif-model-cache.mjs";
import { normalizeModelRgb, resizeModelRgb } from "./image-rgb.mjs";

const GIF_EXTENSION = /\.gif$/i;

export async function preprocessEmbeddingInputs(input, image, options) {
  if (typeof input !== "string" || !GIF_EXTENSION.test(input)) {
    return [await preprocessImage(input, image, options)];
  }
  const decoder = sharp(input, {
    failOn: "none",
    limitInputPixels: 16_000_000,
  });
  const metadata = await decoder.metadata();
  const bytes =
    (metadata.size ?? (await fs.stat(input)).size) <= 64 * 1024 ** 2
      ? await fs.readFile(input)
      : null;
  const samples = bytes ? await gifEmbeddingDecoders(bytes, metadata) : null;
  const inputs = [];
  for (const frame of samples ?? []) {
    try {
      inputs.push(
        normalizeModelRgb(await resizeModelRgb(frame, metadata, image), image)
      );
    } catch {
      // Continue with the remaining usable samples or fall back below.
    }
  }
  return inputs.length
    ? inputs
    : [
        normalizeModelRgb(
          await resizeModelRgb(decoder, metadata, image),
          image
        ),
      ];
}

/** The cached RGB is already resized by exactly the same bicubic processor. */
export async function preprocessImage(input, image, options = {}) {
  if (await isHeifInput(input)) {
    const descriptor = await describeHeifModelCache(
      input,
      image,
      options.cacheDir
    );
    let data = await readHeifModelCache(descriptor);
    if (data) {
      options.onTimings?.({ cacheHit: true });
    } else {
      const result = await resolveHeifResult(input, {
        output: "embedding",
        image,
      });
      data = Buffer.from(result.modelRgb);
      await writeHeifModelCache(descriptor, result.modelPng);
      options.onTimings?.({ ...result.timings, cacheHit: false });
    }
    return normalizeModelRgb(data, image);
  }
  const decoder = sharp(
    typeof input === "string" ? await fs.readFile(input) : input,
    { failOn: "none" }
  );
  return normalizeModelRgb(
    await resizeModelRgb(decoder, await decoder.metadata(), image),
    image
  );
}
