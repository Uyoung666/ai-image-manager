import { and, gt, isNull, lte, or, sql } from "drizzle-orm";
import sharp from "sharp";
import type { getDatabase } from "@/db";
import { photos } from "@/db/schema";
import { gifMetadata } from "../../scripts/gif-frames.mjs";
import {
  aiSourceReady,
  capturePhotoWorkFile,
  photoWorkFileUnchanged,
  photoWorkVersionColumns,
  photoWorkVersionMatch,
} from "./ai/photo-version";
import { gifSource } from "./media-eligibility";
import { invalidateSmartAlbumCache } from "./smart-album-engine";

export const gifMetadataColumns = {
  animationDurationMs: photos.animationDurationMs,
  animationFrameCount: sql<
    number | null
  >`CASE WHEN ${photos.contentRevision} = ${photos.metadataRevision} THEN ${photos.animationFrameCount} END`,
  animationLoopCount: photos.animationLoopCount,
};

const BATCH_SIZE = 16;

export async function backfillGifMetadata(
  db: ReturnType<typeof getDatabase>,
  afterId: number,
  shouldStop: () => boolean
): Promise<number | null> {
  // Keyset traversal keeps the query bounded even in libraries with many
  // unreadable GIFs. Failed rows are eligible again after an app restart.
  const rows = db
    .select(photoWorkVersionColumns)
    .from(photos)
    .where(
      and(
        aiSourceReady,
        gifSource,
        or(
          isNull(photos.animationFrameCount),
          lte(photos.animationFrameCount, 0)
        ),
        gt(photos.id, afterId)
      )
    )
    .orderBy(photos.id)
    .limit(BATCH_SIZE)
    .all();
  let changed = false;
  let cursor = afterId;
  for (const row of rows) {
    if (shouldStop()) {
      break;
    }
    try {
      await capturePhotoWorkFile(row);
      const metadata = gifMetadata(await sharp(row.path).metadata());
      if (shouldStop()) {
        break;
      }
      cursor = row.id;
      if (
        !(metadata.animationFrameCount && (await photoWorkFileUnchanged(row)))
      ) {
        continue;
      }
      if (shouldStop()) {
        break;
      }
      changed =
        db
          .update(photos)
          .set({ ...metadata, format: "gif" })
          .where(
            and(
              photoWorkVersionMatch(row),
              or(
                isNull(photos.animationFrameCount),
                lte(photos.animationFrameCount, 0)
              )
            )
          )
          .run().changes > 0 || changed;
    } catch {
      cursor = row.id;
      // Continue with the next file. A future startup can retry unreadable files.
    }
  }
  if (changed) {
    invalidateSmartAlbumCache();
    const { notifyLibraryChange } = await import("./library-change");
    if (!shouldStop()) {
      notifyLibraryChange(null, "update");
    }
  }
  return shouldStop() || rows.length === BATCH_SIZE ? cursor : null;
}
