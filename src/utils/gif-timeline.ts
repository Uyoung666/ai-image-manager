const GIF_HEADER = /^GIF8[79]a$/;
const MAX_FRAMES = 5000;

function paletteSize(flags: number) {
  return flags >= 128 ? 3 * 2 ** ((flags % 8) + 1) : 0;
}

function graphicDelay(bytes: Uint8Array, offset: number) {
  if (bytes[offset] === 4 && offset + 5 < bytes.length) {
    const centiseconds = bytes[offset + 2] + 256 * bytes[offset + 3];
    return centiseconds >= 2 ? centiseconds * 10 : 100;
  }
  return 100;
}

/** Read frame delays by skipping GIF data sub-blocks without decoding pixels. */
export function readGifTimeline(bytes: Uint8Array): number[] {
  if (
    bytes.length < 13 ||
    !GIF_HEADER.test(new TextDecoder().decode(bytes.subarray(0, 6)))
  ) {
    throw new Error("Invalid GIF header");
  }
  let offset = 13 + paletteSize(bytes[10]);
  let delay = 100;
  let duration = 0;
  const ends: number[] = [];
  const skipSubBlocks = () => {
    while (offset < bytes.length) {
      const length = bytes[offset++];
      if (length === 0) {
        return;
      }
      offset += length;
    }
    throw new Error("Incomplete GIF data");
  };

  while (offset < bytes.length) {
    const marker = bytes[offset++];
    if (marker === 0x3b && ends.length) {
      return ends;
    }
    if (marker === 0x21) {
      const extension = bytes[offset++];
      if (extension === 0xf9) {
        delay = graphicDelay(bytes, offset);
      }
      skipSubBlocks();
    } else if (marker === 0x2c && offset + 10 <= bytes.length) {
      offset += 9 + paletteSize(bytes[offset + 8]) + 1;
      skipSubBlocks();
      duration += delay;
      ends.push(duration);
      delay = 100;
      if (ends.length > MAX_FRAMES) {
        throw new Error("GIF exceeds the frame limit");
      }
    } else {
      break;
    }
  }
  throw new Error("Incomplete GIF timeline");
}

export function gifFrameAt(ends: readonly number[], time: number) {
  let low = 0;
  let high = ends.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (time < ends[middle]) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return low;
}
