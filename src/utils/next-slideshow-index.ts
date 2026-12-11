import type { MediaType } from "@/types/media";

export function nextSlideshowIndex(
  photos: readonly { mediaType?: MediaType }[],
  current: number
): number {
  for (let offset = 1; offset < photos.length; offset++) {
    const index = (current + offset) % photos.length;
    if (photos[index].mediaType !== "video") {
      return index;
    }
  }
  return current;
}
