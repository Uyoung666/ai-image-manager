import sharp from "sharp";

const PIXEL_LIMIT = 16_000_000;
const WORK_LIMIT = 100_000_000;

export function gifMetadata(metadata) {
  if (metadata.format !== "gif") {
    return {};
  }
  const count = metadata.pages ?? 1;
  return {
    animationFrameCount: count,
    animationDurationMs:
      count > 1 && metadata.delay?.length === count
        ? metadata.delay.reduce((sum, delay) => sum + gifFrameDelay(delay), 0)
        : null,
    animationLoopCount: count > 1 ? (metadata.loop ?? null) : null,
  };
}

export function gifFrameDelay(delay) {
  return delay >= 20 ? delay : 100;
}

export function gifSamplePages(count, delays) {
  if (count <= 2) {
    return count === 2 ? [0, 1] : [0];
  }
  const fractions = [0.15, 0.5, 0.85];
  if (delays?.length !== count) {
    return fractions.map((fraction) => Math.round((count - 1) * fraction));
  }
  const duration = delays.reduce((sum, value) => sum + gifFrameDelay(value), 0);
  const pages = [];
  let end = 0;
  for (const [page, delay] of delays.entries()) {
    end += gifFrameDelay(delay);
    while (
      pages.length < fractions.length &&
      end > duration * fractions[pages.length]
    ) {
      pages.push(page);
    }
  }
  return [...new Set(pages)];
}

function canSample(metadata, count) {
  const pixels =
    (metadata.width ?? 0) * (metadata.pageHeight ?? metadata.height ?? 0);
  return (
    pixels > 0 &&
    pixels <= PIXEL_LIMIT &&
    pixels * (metadata.pages ?? 1) * count <= WORK_LIMIT
  );
}

function decodePage(input, page) {
  return sharp(input, { page, limitInputPixels: PIXEL_LIMIT });
}

function samplePixels(input, page) {
  return decodePage(input, page)
    .resize(16, 16, { fit: "fill" })
    .ensureAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer();
}

function isBlank(pixels) {
  let min = 255;
  let max = 0;
  let opaque = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] >= 16) {
      opaque++;
      const luminance = (pixels[i] * 2 + pixels[i + 1] * 5 + pixels[i + 2]) / 8;
      min = Math.min(min, luminance);
      max = Math.max(max, luminance);
    }
  }
  return opaque < 3 || (max - min <= 4 && (max <= 12 || min >= 243));
}

function nearDuplicate(a, b) {
  let error = 0;
  for (let i = 0; i < a.length; i += 4) {
    const x = a[i + 3] / 255;
    const y = b[i + 3] / 255;
    error += Math.abs(x - y) * 255;
    for (let channel = 0; channel < 3; channel++) {
      error += Math.abs(a[i + channel] * x - b[i + channel] * y);
    }
  }
  return error / a.length <= 4;
}

export async function gifCoverPage(input, metadata) {
  const count = metadata.pages ?? 1;
  if (metadata.format !== "gif" || count <= 1) {
    return 0;
  }
  const pixels = metadata.width * (metadata.pageHeight ?? metadata.height);
  if (!(pixels > 0 && pixels <= PIXEL_LIMIT)) {
    throw new Error("GIF_FRAME_LIMIT");
  }
  // Page zero never needs to replay earlier frames. Bound all additional seeks.
  const budget = [3, 2].find((n) => canSample(metadata, n)) ?? 1;
  const pages = [
    0,
    Math.floor(count / 2),
    ...gifSamplePages(count, metadata.delay),
    count - 1,
  ];
  for (const page of [...new Set(pages)].slice(0, budget)) {
    try {
      if (!isBlank(await samplePixels(input, page))) {
        return page;
      }
    } catch {
      // A damaged candidate need not invalidate a later composited frame.
    }
  }
  throw new Error("GIF_NO_USABLE_FRAME");
}

export async function gifEmbeddingDecoders(input, metadata) {
  if (metadata.format !== "gif" || (metadata.pages ?? 1) <= 1) {
    return null;
  }
  if (!canSample(metadata, 8)) {
    const middle = Math.floor(metadata.pages / 2);
    return canSample(metadata, 1)
      ? [decodePage(input, middle).flatten({ background: "#808080" })]
      : null;
  }
  const selected = [];
  const pages = gifSamplePages(metadata.pages, metadata.delay);
  const candidates = [
    ...new Set([
      ...pages,
      Math.floor(metadata.pages / 2),
      metadata.pages - 1,
      0,
    ]),
  ].slice(0, 5);
  for (const page of candidates) {
    try {
      const pixels = await samplePixels(input, page);
      if (
        !(
          isBlank(pixels) ||
          selected.some((item) => nearDuplicate(item.pixels, pixels))
        )
      ) {
        selected.push({ page, pixels });
      }
    } catch {
      // A damaged candidate need not invalidate a usable frame.
    }
    if (selected.length === 3) {
      break;
    }
  }
  return selected.length
    ? selected.map(({ page }) =>
        decodePage(input, page).flatten({ background: "#808080" })
      )
    : null;
}
