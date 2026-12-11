import { VIDEO_MIME_TYPES } from "@/types/media";
import { type MediaFacts, supportsMediaCapability } from "./media-capabilities";
export function isCullPhoto(source: string | MediaFacts): boolean {
  const media = typeof source === "string" ? { filename: source } : source;
  const filename = media.filename ?? "";
  return (
    !Object.hasOwn(
      VIDEO_MIME_TYPES,
      filename.slice(filename.lastIndexOf(".")).toLowerCase()
    ) && supportsMediaCapability(media, "culling")
  );
}

export function cullSourceStatusKey(
  count: number | undefined,
  failed: boolean
) {
  if (failed) {
    return "cullCreateSessionFailed";
  }
  if (count === undefined) {
    return "loading";
  }
  return count === 0 ? "cullNoEligiblePhotos" : "cullEligibleSelected";
}
