import { readGifTimeline } from "./gif-timeline";

// Electron's bundled lib.dom types do not expose ImageDecoder in every
// TypeScript version supported by the project.
interface Decoder {
  close(): void;
  decode(options: { frameIndex: number }): Promise<{ image: VideoFrame }>;
  tracks: {
    ready: Promise<void>;
    selectedTrack: { frameCount: number } | null;
  };
}

const ImageDecoder = (
  globalThis as unknown as {
    ImageDecoder?: new (options: {
      data: Uint8Array;
      preferAnimation: boolean;
      type: string;
    }) => Decoder;
  }
).ImageDecoder;
const publish = self.postMessage.bind(self) as (
  data: unknown,
  transfer?: Transferable[]
) => void;
let decoder: Decoder | undefined;

async function openGif(url: string) {
  if (!ImageDecoder) {
    throw new Error("ImageDecoder unavailable");
  }
  const response = await fetch(url);
  if (!(response.ok && response.body)) {
    throw new Error("GIF could not be loaded");
  }
  const maxBytes = 64 * 1024 ** 2;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) {
      break;
    }
    length += chunk.value.length;
    if (length > maxBytes) {
      await reader.cancel();
      throw new Error("GIF exceeds the file size limit");
    }
    chunks.push(chunk.value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const ends = readGifTimeline(bytes);
  const width = bytes[6] + bytes[7] * 256;
  const height = bytes[8] + bytes[9] * 256;
  if (
    !(width && height) ||
    width * height > 16_000_000 ||
    width * height * ends.length > 512_000_000
  ) {
    throw new Error("GIF exceeds the decoding budget");
  }
  decoder = new ImageDecoder({
    data: bytes,
    preferAnimation: true,
    type: "image/gif",
  });
  await decoder.tracks.ready;
  if (decoder.tracks.selectedTrack?.frameCount !== ends.length) {
    throw new Error("GIF frame count mismatch");
  }
  publish({ type: "ready", ends });
}

self.addEventListener(
  "message",
  async (event: MessageEvent<{ url: string } | { index: number }>) => {
    try {
      if ("url" in event.data) {
        await openGif(event.data.url);
        return;
      }
      const { index } = event.data;
      const result = await decoder?.decode({ frameIndex: index });
      if (result) {
        publish({ type: "frame", index, image: result.image }, [result.image]);
      }
    } catch {
      decoder?.close();
      decoder = undefined;
      publish({ type: "error" });
    }
  }
);
