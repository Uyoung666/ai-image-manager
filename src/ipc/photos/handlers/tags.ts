import { os } from "@orpc/server";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDatabase } from "@/db";
import { folders, photos, photoTags, tags } from "@/db/schema";
import {
  getAiControlState,
  isAutoTaggingActive,
  isAutoTaggingPhoto,
} from "@/services/ai/state";
import { suggestTags as aiSuggestTags } from "@/services/ai-embedder";
import { getFolderSubtreeIds } from "@/services/folder-hierarchy";
import { invalidateSmartAlbumCache } from "@/services/smart-album-engine";
import { invalidateTagSearch } from "@/services/tag-search-revision";
import { IdSchema } from "./shared";

export const suggestTags = os.input(IdSchema).handler(async ({ input }) => {
  const db = getDatabase();
  const photo = db
    .select({ isAiProcessed: photos.isAiProcessed, path: photos.path })
    .from(photos)
    .where(and(eq(photos.id, input.id), eq(photos.mediaType, "image")))
    .get();
  if (!photo) {
    return { photoId: input.id, suggestions: [] };
  }
  if (isAutoTaggingPhoto(input.id)) {
    return {
      busy: true,
      photoId: input.id,
      reason: "tagging" as const,
      suggestions: [],
    };
  }
  if (isAutoTaggingActive()) {
    return {
      busy: true,
      photoId: input.id,
      reason: "busy" as const,
      suggestions: [],
    };
  }
  if (getAiControlState() !== "idle") {
    return {
      busy: true,
      photoId: input.id,
      reason: "indexing" as const,
      suggestions: [],
    };
  }
  try {
    const suggestions = await aiSuggestTags(photo.path, 0.25, input.id);
    return { photoId: input.id, suggestions };
  } catch {
    return { photoId: input.id, suggestions: [] };
  }
});

export const getPhotoTagAnalysisStatus = os
  .input(IdSchema)
  .handler(({ input }) => {
    const db = getDatabase();
    const photo = db
      .select({ isAiProcessed: photos.isAiProcessed })
      .from(photos)
      .where(and(eq(photos.id, input.id), eq(photos.mediaType, "image")))
      .get();
    if (!photo) {
      return { state: "unavailable" as const };
    }
    if (isAutoTaggingPhoto(input.id)) {
      return { state: "tagging" as const };
    }
    if (isAutoTaggingActive()) {
      return { state: "busy" as const };
    }
    if (getAiControlState() !== "idle") {
      return { state: "indexing" as const };
    }
    return {
      indexed: photo.isAiProcessed,
      state: "ready" as const,
    };
  });

export const getTags = os
  .input(z.object({ folderId: z.number().optional() }).optional())
  .handler(({ input }) => {
    const db = getDatabase();
    const folderId = input?.folderId;

    const allTags = db.select().from(tags).orderBy(tags.name).all();

    interface TagPhotoRow {
      photoId: number;
      tagId: number;
    }
    const baseQuery = db
      .select({ tagId: photoTags.tagId, photoId: photoTags.photoId })
      .from(photoTags)
      .innerJoin(photos, eq(photos.id, photoTags.photoId));
    const folderIds = folderId
      ? getFolderSubtreeIds(
          db
            .select({ id: folders.id, parentId: folders.parentId })
            .from(folders)
            .all(),
          folderId
        )
      : [];
    const pairs = (
      folderId
        ? baseQuery
            .where(
              and(
                isNull(photos.deletedAt),
                folderIds.length > 0
                  ? inArray(photos.folderId, folderIds)
                  : eq(photos.folderId, folderId)
              )
            )
            .all()
        : baseQuery.where(isNull(photos.deletedAt)).all()
    ) as TagPhotoRow[];

    const directPhotos = new Map<number, Set<number>>();
    for (const r of pairs) {
      let set = directPhotos.get(r.tagId);
      if (!set) {
        set = new Set();
        directPhotos.set(r.tagId, set);
      }
      set.add(r.photoId);
    }

    const childrenMap = new Map<number, number[]>();
    for (const t of allTags) {
      const pid = t.parentId;
      if (pid != null) {
        const list = childrenMap.get(pid);
        if (list) {
          list.push(t.id);
        } else {
          childrenMap.set(pid, [t.id]);
        }
      }
    }

    // Aggregate self + descendant photo IDs into a Set so a photo carrying
    // multiple sub-tags of the same parent is only counted once.
    function collectPhotos(
      tagId: number,
      acc: Set<number>,
      visited: Set<number>
    ): void {
      if (visited.has(tagId)) {
        return;
      }
      visited.add(tagId);
      const own = directPhotos.get(tagId);
      if (own) {
        for (const pid of own) {
          acc.add(pid);
        }
      }
      const kids = childrenMap.get(tagId);
      if (kids) {
        for (const kid of kids) {
          collectPhotos(kid, acc, visited);
        }
      }
    }

    const result = allTags.map((t) => {
      const acc = new Set<number>();
      collectPhotos(t.id, acc, new Set());
      return {
        id: t.id,
        name: t.name,
        color: t.color,
        parentId: t.parentId,
        photoCount: acc.size,
      };
    });

    result.sort(
      (a, b) => b.photoCount - a.photoCount || a.name.localeCompare(b.name)
    );
    return result;
  });

export const getPhotoTags = os.input(IdSchema).handler(({ input }) => {
  const db = getDatabase();
  return db
    .select({
      id: tags.id,
      name: tags.name,
      color: tags.color,
      confidence: photoTags.confidence,
      isConfirmed: photoTags.isConfirmed,
      origin: photoTags.origin,
      userConfirmed: photoTags.userConfirmed,
    })
    .from(photoTags)
    .innerJoin(tags, eq(photoTags.tagId, tags.id))
    .where(eq(photoTags.photoId, input.id))
    .all();
});

export const addTag = os
  .input(
    z.object({
      name: z.string().min(1).max(50),
      color: z.string().optional(),
      parentId: z.number().optional(),
    })
  )
  .handler(({ input }) => {
    const db = getDatabase();
    const existing = db
      .select()
      .from(tags)
      .where(eq(tags.name, input.name))
      .get();
    if (existing) {
      return existing;
    }
    const result = db
      .insert(tags)
      .values({
        name: input.name,
        color: input.color || null,
        parentId: input.parentId || null,
      })
      .returning({ insertedId: tags.id })
      .get();
    return {
      id: result?.insertedId,
      name: input.name,
      color: input.color || null,
      parentId: input.parentId || null,
    };
  });

export const setPhotoTag = os
  .input(z.object({ photoId: z.number(), tagId: z.number() }))
  .handler(({ input }) => {
    const db = getDatabase();
    const photo = db
      .select({ id: photos.id })
      .from(photos)
      .where(
        and(
          eq(photos.id, input.photoId),
          eq(photos.mediaType, "image"),
          isNull(photos.deletedAt)
        )
      )
      .get();
    if (!photo) {
      return { ok: false };
    }
    db.insert(photoTags)
      .values({
        photoId: input.photoId,
        tagId: input.tagId,
        confidence: null,
        isConfirmed: true,
        origin: "manual",
        userConfirmed: true,
      })
      .onConflictDoUpdate({
        target: [photoTags.photoId, photoTags.tagId],
        set: {
          confidence: null,
          isConfirmed: true,
          origin: "manual",
          userConfirmed: true,
        },
      })
      .run();
    invalidateTagSearch();
    invalidateSmartAlbumCache();
    return { ok: true };
  });

export const removePhotoTag = os
  .input(z.object({ photoId: z.number(), tagId: z.number() }))
  .handler(({ input }) => {
    const db = getDatabase();
    db.delete(photoTags)
      .where(
        sql`${photoTags.photoId} = ${input.photoId} AND ${photoTags.tagId} = ${input.tagId}`
      )
      .run();
    invalidateTagSearch();
    invalidateSmartAlbumCache();
    return { ok: true };
  });

export const confirmPhotoTag = os
  .input(z.object({ photoId: z.number(), tagId: z.number() }))
  .handler(({ input }) => {
    const db = getDatabase();
    db.update(photoTags)
      .set({ isConfirmed: true, userConfirmed: true })
      .where(
        sql`${photoTags.photoId} = ${input.photoId} AND ${photoTags.tagId} = ${input.tagId}`
      )
      .run();
    invalidateTagSearch();
    invalidateSmartAlbumCache();
    return { ok: true };
  });

export const deleteTag = os.input(IdSchema).handler(({ input }) => {
  const db = getDatabase();
  // Re-parent child tags to root
  db.update(tags)
    .set({ parentId: null })
    .where(eq(tags.parentId, input.id))
    .run();
  db.delete(photoTags).where(eq(photoTags.tagId, input.id)).run();
  db.delete(tags).where(eq(tags.id, input.id)).run();
  invalidateTagSearch();
  invalidateSmartAlbumCache();
  return { ok: true };
});
