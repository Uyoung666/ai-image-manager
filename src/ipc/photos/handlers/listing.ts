import fs from "node:fs";
import path from "node:path";
import { ORPCError, os } from "@orpc/server";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { app } from "electron";
import { getDatabase } from "@/db";
import {
  exifData,
  faceIdentities,
  faceIdentityMembers,
  folders,
  photos,
  photoTags,
} from "@/db/schema";
import {
  drainVectorRemovals,
  queueVectorRemoval,
} from "@/services/ai/removal-journal";
import { mediaCatalogColumns } from "@/services/gallery-listing";
import { gifMetadataColumns } from "@/services/gif-metadata";
import { cleanThumbnails, idBatches } from "@/services/library-batches";
import { libraryStatusColumns } from "@/services/library-status-query";
import { readPhotoExif } from "@/services/photo-exif";
import { buildPhotoListFilter } from "@/services/photo-list-filter";

const _GLOB_WILDCARD_RE = /[*?[]/;

import { deleteColorVectors, deletePhotoVectors } from "@/services/ai-embedder";
import {
  getFolderSubtreeIds,
  getFolderTotalPhotoCounts,
} from "@/services/folder-hierarchy";
import { reloadFolderMatcher } from "@/services/folder-matcher";
import {
  cancelAllImports,
  cancelCurrentImport,
  cancelQueuedImports,
  enqueueImport,
  getImportQueueStatus,
} from "@/services/import-queue";
import { unwatchFolder } from "@/services/indexer";
import { deletePhotoThumbnails } from "@/services/thumbnailer";
import {
  FolderAppearanceSchema,
  FolderSchema,
  IdSchema,
  ListSchema,
} from "./shared";

function logIpcError(handlerName: string, err: unknown): void {
  try {
    const logDir = path.join(app.getPath("userData"), "logs");
    fs.mkdirSync(logDir, { recursive: true });
    const e = err as { message?: string; stack?: string };
    const detail = e?.stack ?? e?.message ?? String(err);
    fs.writeFileSync(
      path.join(logDir, "ipc-error.log"),
      `${new Date().toISOString()} [${handlerName}] ${detail}\n\n`,
      { flag: "a" }
    );
  } catch {
    /* best-effort */
  }
}

// ── Import Queue — sequential folder import ───────────────────────

/**
 * Enqueue a folder for import. Returns immediately so the frontend
 * is not blocked while scanning and AI embedding run in the background.
 */
export const scanFolder = os.input(FolderSchema).handler(({ input }) => {
  try {
    const resolved = path.resolve(input.path);
    if (!(fs.existsSync(resolved) && fs.statSync(resolved).isDirectory())) {
      throw new ORPCError("BAD_REQUEST", {
        message: `Folder does not exist or is not a directory: ${resolved}`,
      });
    }

    const task = enqueueImport(resolved);
    return { status: task.status, position: task.position, id: task.id };
  } catch (err) {
    logIpcError("scanFolder", err);
    const message = (err as Error)?.message ?? String(err);
    if (err instanceof ORPCError) {
      throw err;
    }
    throw new ORPCError("INTERNAL_SERVER_ERROR", { message });
  }
});

export const stopScanning = os.handler(() => {
  return { stopped: cancelCurrentImport() };
});

export const cancelAllImports_h = os.handler(() => {
  cancelAllImports();
  return { stopped: true };
});

/** Get current import queue status (pending, running, history). */
export const getImportQueueStatus_h = os.handler(() => {
  return getImportQueueStatus();
});

/** Cancel all queued (not-yet-started) imports without affecting the running one. */
export const cancelQueuedImports_h = os.handler(() => {
  const cancelled = cancelQueuedImports();
  return { cancelled: cancelled.length };
});

export const getFolders = os.handler(() => {
  const db = getDatabase();
  const allFolders = db
    .select()
    .from(folders)
    .orderBy(desc(folders.lastScannedAt))
    .all();

  const totalPhotoCounts = getFolderTotalPhotoCounts(allFolders);

  return allFolders.map((f) => ({
    ...f,
    totalPhotoCount: totalPhotoCounts.get(f.id) ?? f.photoCount,
  }));
});

export const updateFolderAppearance = os
  .input(FolderAppearanceSchema)
  .handler(({ input }) => {
    const db = getDatabase();
    const updated = db
      .update(folders)
      .set({ appearanceColor: input.color, appearanceIcon: input.icon })
      .where(eq(folders.id, input.id))
      .returning({
        appearanceColor: folders.appearanceColor,
        appearanceIcon: folders.appearanceIcon,
        id: folders.id,
      })
      .get();
    if (!updated) {
      throw new Error("Folder not found");
    }
    return updated;
  });

export const deleteFolder = os.input(IdSchema).handler(async ({ input }) => {
  const db = getDatabase();
  const folder = db
    .select({ id: folders.id, path: folders.path })
    .from(folders)
    .where(eq(folders.id, input.id))
    .get();
  if (!folder) {
    return { success: true };
  }

  await unwatchFolder(folder.path);

  // 1) Recursively collect all descendant folder IDs with cycle detection.
  const folderHierarchy = db
    .select({ id: folders.id, parentId: folders.parentId, path: folders.path })
    .from(folders)
    .all();
  const allFolderIds = getFolderSubtreeIds(folderHierarchy, input.id);
  const descendantIds = allFolderIds.filter((id) => id !== input.id);

  // 2) Collect all photos belonging to any of these folders.
  //    This includes both active and soft-deleted photos — when the original
  //    Active photos are removed with the folder. Soft-deleted photos keep
  //    their retention period and become unassigned through the folder FK.
  const folderSet = new Set(allFolderIds);
  const folderPhotos = idBatches(allFolderIds).flatMap((batch) =>
    db
      .select({ id: photos.id, path: photos.path, deletedAt: photos.deletedAt })
      .from(photos)
      .where(inArray(photos.folderId, batch))
      .all()
  );
  // 3) Also catch orphan photos under the folder path that have no valid folderId
  const escapedPath = folder.path.replace(/'/g, "''");
  const normalizedPath = escapedPath.replace(/\\/g, "/");
  const orphanPhotos = db
    .select({ id: photos.id, path: photos.path, deletedAt: photos.deletedAt })
    .from(photos)
    .where(
      sql`(${photos.folderId} IS NULL OR ${photos.folderId} NOT IN (
        SELECT id FROM folders
      )) AND REPLACE(${photos.path}, '\\', '/') LIKE ${`${normalizedPath}/%`}`
    )
    .all();
  const photosById = new Map(
    [...folderPhotos, ...orphanPhotos].map((photo) => [photo.id, photo])
  );
  // Active photos leave the catalog with the folder. Soft-deleted photos stay
  // in Recently Deleted; deleting the folder sets their folderId to NULL via FK.
  const activePhotos = [...photosById.values()].filter(
    (photo) => photo.deletedAt === null
  );
  const allPhotoIds = activePhotos.map((photo) => photo.id);
  const allPhotoPaths = activePhotos.map((photo) => photo.path);

  // 4) Execute deletions in a transaction
  // parent_id FK uses ON DELETE SET NULL, so deletion order is safe in any direction
  const { forgetInterruptedImports } = await import("@/services/import-queue");
  db.transaction(() => {
    forgetInterruptedImports(
      folderHierarchy
        .filter((entry) => folderSet.has(entry.id))
        .map((entry) => entry.path)
    );
    queueVectorRemoval(db, allPhotoIds);
    for (const chunk of idBatches(allPhotoIds)) {
      db.delete(exifData).where(inArray(exifData.photoId, chunk)).run();
      db.delete(photoTags).where(inArray(photoTags.photoId, chunk)).run();
      db.delete(photos).where(inArray(photos.id, chunk)).run();
    }

    for (const fid of descendantIds) {
      db.delete(folders).where(eq(folders.id, fid)).run();
    }

    db.delete(folders).where(eq(folders.id, input.id)).run();
  });

  // 4b) Clean up face identities orphaned by cascade deletion
  if (allPhotoIds.length > 0) {
    // Delete identities that no longer have any members
    const emptyIds = db
      .select({ id: faceIdentities.id })
      .from(faceIdentities)
      .leftJoin(
        faceIdentityMembers,
        eq(faceIdentityMembers.identityId, faceIdentities.id)
      )
      .where(sql`${faceIdentityMembers.faceVectorId} IS NULL`)
      .all()
      .map((r) => r.id);
    for (const chunk of idBatches(emptyIds)) {
      db.delete(faceIdentities).where(inArray(faceIdentities.id, chunk)).run();
    }
    // Recalculate faceCount for identities that still have members
    db.run(
      sql`UPDATE face_identities SET face_count = (
        SELECT COUNT(DISTINCT fv.photo_id) FROM face_identity_members fim
        JOIN face_vectors fv ON fv.id = fim.face_vector_id
        WHERE fim.identity_id = face_identities.id
      )`
    );
  }

  // 5) Clean up thumbnails, AI vectors (outside transaction, best-effort)
  await Promise.all([
    cleanThumbnails(allPhotoPaths, deletePhotoThumbnails),
    drainVectorRemovals(db, deletePhotoVectors, deleteColorVectors),
  ]);

  // 6) Reload folder matcher so watchers pick up the change
  reloadFolderMatcher();

  // 7) Flush COUNT cache so the frontend sees the updated total immediately
  invalidateCountCache();

  return { success: true };
});

// ── Total COUNT cache ───────────────────────────────────────────────
// 避免每次翻页在数十万行表上执行 COUNT(*)，TTL 10 秒内复用上次结果。
// 大规模导入完成后应调用 invalidateCountCache() 立即刷新。
const COUNT_CACHE_TTL = 10_000;
const MAX_COUNT_CACHE = 50;

/** 清空 COUNT 缓存，在导入/删除大批量照片后调用以确保计数即时准确。 */
export function invalidateCountCache(): void {
  totalCache.clear();
}
const totalCache = new Map<string, { value: number; timestamp: number }>();

// Photo listing
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Listing keeps filter, count-cache, and pagination behavior in one route.
export const listPhotos = os.input(ListSchema).handler(({ input }) => {
  const db = getDatabase();
  const {
    folderId,
    ungroupedOnly,
    tagId,
    search,
    favoriteOnly,
    sort,
    order,
    offset,
    limit,
  } = input;

  // 显式字段选择：排除 phash / contentHash / vectorId 等瀑布流不用的重型字段，
  // 每条照片节省约 116+ bytes 的结构化克隆传输
  let query = db
    .select({
      ...libraryStatusColumns,
      id: photos.id,
      path: photos.path,
      folderId: photos.folderId,
      filename: photos.filename,
      ...gifMetadataColumns,
      fileSize: photos.fileSize,
      fileDate: photos.fileDate,
      width: photos.width,
      height: photos.height,
      ...mediaCatalogColumns,
      thumbnailPath: photos.thumbnailPath,
      dominantColors: photos.dominantColors,
      isFavorite: photos.isFavorite,
      isIndexed: photos.isIndexed,
      isAiProcessed: photos.isAiProcessed,
      isFaceProcessed: photos.isFaceProcessed,
    })
    .from(photos)
    .$dynamic();

  const {
    conditions,
    effectiveTagIds,
    effectiveTagMode,
    selectedDescendantIds,
    ungroupedCondition,
  } = buildPhotoListFilter(input);

  query = query.where(and(...conditions));

  let sortCol:
    | typeof photos.fileDate
    | typeof photos.filename
    | typeof photos.fileSize = photos.fileDate;
  if (sort === "name") {
    sortCol = photos.filename;
  } else if (sort === "size") {
    sortCol = photos.fileSize;
  }
  query = query.orderBy(order === "asc" ? sortCol : desc(sortCol));

  // Build cache key from filter-relevant params (excluding sort/order/offset/limit)
  const countCacheKey = JSON.stringify({
    folderId: folderId ?? null,
    tagId: tagId ?? null,
    tagIds: effectiveTagIds ?? null,
    tagMode: effectiveTagMode,
    search: search ?? null,
    favoriteOnly: favoriteOnly ?? null,
    libraryStatus: input.libraryStatus ?? null,
    ungroupedOnly: ungroupedOnly ?? false,
  });

  let total: number;
  const cachedTotal = totalCache.get(countCacheKey);
  if (cachedTotal && Date.now() - cachedTotal.timestamp < COUNT_CACHE_TTL) {
    total = cachedTotal.value;
  } else {
    // Build filtered count query with same conditions
    let countQuery = db
      .select({ count: sql<number>`count(*)` })
      .from(photos)
      .$dynamic();
    countQuery = countQuery.where(and(...conditions));
    total = countQuery.get()?.count || 0;

    // Evict oldest entry if at capacity, then store
    if (totalCache.size >= MAX_COUNT_CACHE) {
      const lru = totalCache.keys().next().value;
      if (lru !== undefined) {
        totalCache.delete(lru);
      }
    }
    totalCache.set(countCacheKey, { value: total, timestamp: Date.now() });
  }
  let items = query
    .limit(limit)
    .offset(offset)
    .all()
    .map((photo) => ({
      ...photo,
      thumbnailSmallPath: null,
    }));
  if (items.length > 0 && selectedDescendantIds.length > 0) {
    const selectedPhotoIds = items.map((photo) => photo.id);
    const matchingTagSources = db
      .select({
        origin: photoTags.origin,
        photoId: photoTags.photoId,
        userConfirmed: photoTags.userConfirmed,
      })
      .from(photoTags)
      .where(
        and(
          inArray(photoTags.photoId, selectedPhotoIds),
          inArray(photoTags.tagId, selectedDescendantIds)
        )
      )
      .all();
    const trustedPhotoIds = new Set(
      matchingTagSources
        .filter((row) => row.origin === "manual" || Boolean(row.userConfirmed))
        .map((row) => row.photoId)
    );
    items = items.map((photo) => ({
      ...photo,
      match: {
        kind: "tagFilter" as const,
        origin: trustedPhotoIds.has(photo.id)
          ? ("manual" as const)
          : ("auto" as const),
      },
    }));
  }

  let totalAll: number | undefined;
  if (ungroupedCondition) {
    const allCountQuery = db
      .select({ count: sql<number>`count(*)` })
      .from(photos)
      .$dynamic();
    const filteredAllCountQuery = allCountQuery.where(
      and(...conditions.filter((condition) => condition !== ungroupedCondition))
    );
    totalAll = filteredAllCountQuery.get()?.count || 0;
  }

  return {
    items,
    total,
    ...(totalAll === undefined ? {} : { totalAll }),
    offset,
    limit,
  };
});

// Photo detail
export const getPhotoDetail = os.input(IdSchema).handler(({ input }) => {
  const db = getDatabase();
  const photo = db
    .select({
      ...libraryStatusColumns,
      id: photos.id,
      path: photos.path,
      folderId: photos.folderId,
      filename: photos.filename,
      ...gifMetadataColumns,
      fileSize: photos.fileSize,
      fileDate: photos.fileDate,
      width: photos.width,
      height: photos.height,
      ...mediaCatalogColumns,
      colorSpace: photos.colorSpace,
      hasAlpha: photos.hasAlpha,
      thumbnailPath: photos.thumbnailPath,
      thumbnailSize: photos.thumbnailSize,
      duelPreviewPath: photos.duelPreviewPath,
      dominantColors: photos.dominantColors,
      colorBucket: photos.colorBucket,
      vectorId: photos.vectorId,
      isIndexed: photos.isIndexed,
      isAiProcessed: photos.isAiProcessed,
      isFaceProcessed: photos.isFaceProcessed,
      faceProcessingError: photos.faceProcessingError,
      isFavorite: photos.isFavorite,
      deletedAt: photos.deletedAt,
      deletionBatchId: photos.deletionBatchId,
      createdAt: photos.createdAt,
    })
    .from(photos)
    .where(eq(photos.id, input.id))
    .get();
  return photo || null;
});

export const getPhotoExif = os
  .input(IdSchema)
  .handler(({ input }) => readPhotoExif(input.id));
