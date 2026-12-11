export const VIDEO_MIME_TYPES: Readonly<Record<string, string>> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
};

export const VIDEO_IMPORT_SETTING = "library.importVideos";
export const PHOTO_ACTION_IMAGE_REQUIRED = "PHOTO_ACTION_IMAGE_REQUIRED";
export type MediaType = "image" | "video";

export interface VideoMetadata {
  audioCodec?: string | null;
  durationMs?: number | null;
  frameRate?: number | null;
  videoBitrate?: number | null;
  videoCodec?: string | null;
}

export function formatVideoDuration(durationMs: number): string {
  const total = Math.floor(durationMs / 1000);
  const seconds = String(total % 60).padStart(2, "0");
  const minutes = String(Math.floor(total / 60) % 60).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  return hours ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}
