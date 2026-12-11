import { sql } from "drizzle-orm";
import { photos } from "@/db/schema";

export const mediaColumns = {
  mediaType: photos.mediaType,
  format: photos.format,
  animationFrameCount: photos.animationFrameCount,
  metadataRevision: photos.metadataRevision,
  contentRevision: photos.contentRevision,
  sourceStatus: photos.sourceStatus,
};
const normalizedFormat = sql`lower(trim(coalesce(${photos.format}, '')))`;
export const gifSource = sql`(${normalizedFormat} = 'gif' OR lower(${photos.filename}) LIKE '%.gif' OR lower(${photos.path}) LIKE '%.gif')`;
export const cullEligible = sql`(${photos.mediaType} = 'image' AND NOT ${gifSource})`;
export const currentGif = sql`(${photos.mediaType} = 'image' AND ${gifSource} AND ${normalizedFormat} IN ('','gif') AND ${photos.metadataRevision} = ${photos.contentRevision})`;
export const staticEligible = sql`(${cullEligible} OR (${currentGif} AND coalesce(${photos.animationFrameCount},0) = 1 AND ${photos.sourceStatus} IN ('available','unverified')))`;
