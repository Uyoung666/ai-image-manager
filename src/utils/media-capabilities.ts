import type { MediaType } from "@/types/media";

export interface MediaFacts {
  animationFrameCount?: number | null;
  contentRevision?: number;
  filename?: string;
  format?: string | null;
  mediaType?: MediaType;
  metadataRevision?: number;
  path?: string;
  sourceStatus?: string | null;
}

export type MediaKind =
  | "still"
  | "gif-single"
  | "gif-animated"
  | "gif-unknown"
  | "video";
export type MediaCapability =
  | "image-management"
  | "culling"
  | "face-detection"
  | "sequence"
  | "similar-detection"
  | "exact-detection"
  | "semantic-analysis"
  | "static-output"
  | "original-delivery";

const GIF_PATH = /[.]gif$/i;
export function isGifPath(path?: string | null) {
  return !!path && GIF_PATH.test(path);
}
export function classifyMedia(media: MediaFacts): MediaKind {
  if (media.mediaType === "video") {
    return "video";
  }
  const format = media.format?.trim().toLowerCase();
  if (
    format !== "gif" &&
    !isGifPath(media.filename) &&
    !isGifPath(media.path)
  ) {
    return "still";
  }
  const frames = media.animationFrameCount ?? 0;
  if (
    (format && format !== "gif") ||
    media.metadataRevision !== media.contentRevision ||
    !Number.isSafeInteger(frames) ||
    frames < 1
  ) {
    return "gif-unknown";
  }
  return frames === 1 ? "gif-single" : "gif-animated";
}

export function supportsMediaCapability(
  media: MediaFacts,
  capability: MediaCapability
) {
  const kind = classifyMedia(media);
  if (kind === "video") {
    return false;
  }
  switch (capability) {
    case "culling":
      return kind === "still";
    case "face-detection":
    case "sequence":
    case "similar-detection":
      return (
        kind === "still" ||
        (kind === "gif-single" &&
          (!media.sourceStatus ||
            ["available", "unverified"].includes(media.sourceStatus)))
      );
    default:
      return true;
  }
}

export function requiresStaticFrameWarning(media: MediaFacts) {
  const kind = classifyMedia(media);
  return kind === "gif-animated" || kind === "gif-unknown";
}

export function emptyActionScope() {
  return {
    imageIds: [] as number[],
    cullIds: [] as number[],
    staticAnalysisIds: [] as number[],
    selectedCount: 0,
    videoCount: 0,
    gifCount: 0,
    animatedGifCount: 0,
    unknownGifCount: 0,
  };
}
export type PhotoActionScope = ReturnType<typeof emptyActionScope>;
