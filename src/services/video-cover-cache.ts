import fs from "node:fs";
import path from "node:path";
import { getDataPath } from "@/utils/data-path";
import { resolveSafePath } from "@/utils/path-security";
import { validateThumbnail } from "./thumbnail-validation";

// Revisit videos whose cover references were cleared by the photo cache audit.
export const VIDEO_COVER_VERSION = 2;
export const VIDEO_COVER_EDGE = 1280;

export function videoCoverPath(id: number, legacy = false): string | null {
  const root = getDataPath();
  const directory = path.join(root, "video-covers");
  const file = path.join(directory, legacy ? `${id}.webp` : `${id}-cover.webp`);
  // Constrain both the cache directory and the individual file.
  return resolveSafePath(file, [root]) && resolveSafePath(file, [directory])
    ? file
    : null;
}

export async function readVideoCover(file: string | null) {
  if (!file) {
    return null;
  }
  try {
    const stats = await fs.promises.stat(file);
    if (!stats.isFile()) {
      return null;
    }
    await validateThumbnail(file, stats, true);
    return { file, stats };
  } catch {
    return null;
  }
}
