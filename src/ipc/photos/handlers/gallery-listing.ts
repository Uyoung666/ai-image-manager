import { os } from "@orpc/server";
import { and, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDatabase } from "@/db";
import { photos } from "@/db/schema";
import {
  getGalleryLayoutPrefix,
  getGalleryPhotosByIds,
  getGalleryThumbnailSources,
  listGalleryPhotos,
} from "@/services/gallery-listing";
import { mediaColumns } from "@/services/media-eligibility";
import { describeGalleryThumbnails } from "@/services/thumbnail-identity";
import { getGalleryThumbnailHint } from "@/services/thumbnailer";
import {
  classifyMedia,
  emptyActionScope,
  supportsMediaCapability,
} from "@/utils/media-capabilities";
import { BatchPhotoIdsSchema, ListSchema } from "./shared";

const schema = ListSchema.omit({ offset: true }).extend({
  cursor: z.string().max(4096).nullish(),
  direction: z.enum(["next", "previous"]).optional(),
  layoutOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).default(100),
});
// Listing never waits for filesystem metadata. Visible cards share the bounded
// on-demand descriptor queue, including the first dense viewport.
export const listPhotoPage = os
  .input(schema)
  .errors({
    GALLERY_CURSOR_EXPIRED: { status: 409, message: "GALLERY_CURSOR_EXPIRED" },
  })
  .handler(({ input, errors }) => {
    let page: ReturnType<typeof listGalleryPhotos>;
    try {
      page = listGalleryPhotos(input);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "GALLERY_CURSOR_EXPIRED"
      ) {
        // Plain Error messages are hidden by the message-port RPC transport.
        // Keep cursor recovery distinguishable from an unexpected server fault.
        throw errors.GALLERY_CURSOR_EXPIRED();
      }
      throw error;
    }
    return page;
  });
export const getPhotoLayoutPrefix = os
  .input(
    schema.extend({
      targetId: z.number().int().positive(),
      fallbackIds: z.array(z.number().int().positive()).max(2).optional(),
      fallbackIndex: z.number().int().nonnegative().optional(),
    })
  )
  .handler(({ input }) =>
    getGalleryLayoutPrefix(
      input,
      input.targetId,
      input.fallbackIds,
      input.fallbackIndex
    )
  );
export const getPhotosByIds = os
  .input(BatchPhotoIdsSchema)
  .handler(({ input }) => getGalleryPhotosByIds(input.ids));

export const getPhotoActionScope = os
  .input(BatchPhotoIdsSchema)
  .handler(({ input }) => {
    const rows = getDatabase()
      .select({
        id: photos.id,
        ...mediaColumns,
        path: photos.path,
        filename: photos.filename,
      })
      .from(photos)
      .where(and(inArray(photos.id, input.ids), isNull(photos.deletedAt)))
      .all();
    const byId = new Map(rows.map((row) => [row.id, row]));
    const scope = emptyActionScope();
    for (const id of new Set(input.ids)) {
      const row = byId.get(id);
      if (!row) {
        continue;
      }
      scope.selectedCount++;
      const kind = classifyMedia(row);
      if (kind === "video") {
        scope.videoCount++;
        continue;
      }
      scope.imageIds.push(id);
      if (kind === "still") {
        scope.cullIds.push(id);
      } else {
        scope.gifCount++;
      }
      if (kind === "gif-animated") {
        scope.animatedGifCount++;
      }
      if (kind === "gif-unknown") {
        scope.unknownGifCount++;
      }
      if (supportsMediaCapability(row, "sequence")) {
        scope.staticAnalysisIds.push(id);
      }
    }
    return scope;
  });

export const getPhotoThumbnailVersions = os
  .input(
    BatchPhotoIdsSchema.extend({
      priority: z.number().int().min(0).max(2).default(2),
      edge: z
        .union([
          z.literal(256),
          z.literal(512),
          z.literal(1024),
          z.literal(2048),
        ])
        .optional(),
      edges: z
        .array(
          z.object({
            id: z.number().int().positive(),
            edge: z.union([
              z.literal(256),
              z.literal(512),
              z.literal(1024),
              z.literal(2048),
            ]),
          })
        )
        .max(1000)
        .optional(),
    })
  )
  .handler(async ({ input }) => {
    const edges = new Map(input.edges?.map((item) => [item.id, item.edge]));
    const records = await describeGalleryThumbnails(
      getGalleryThumbnailSources(input.ids),
      input.priority,
      input.edge || edges.size > 0
        ? (photo, stat, readStat) =>
            getGalleryThumbnailHint(
              photo,
              edges.get(photo.id) ?? input.edge ?? 512,
              stat,
              readStat,
              photo
            )
        : undefined
    );
    return records.map(({ id, thumbnailVersion, availableEdge }) => ({
      id,
      thumbnailVersion,
      availableEdge,
    }));
  });
