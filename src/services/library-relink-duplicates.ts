import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import type { getDatabase } from "@/db";
import { folders, photos } from "@/db/schema";
import { importPathKey } from "@/utils/import-path";
import { containsLibraryPath } from "@/utils/library-roots";
import { libraryPathCondition } from "./library-source";

type Db = ReturnType<typeof getDatabase>;
type Folder = typeof folders.$inferSelect;
type Photo = typeof photos.$inferSelect;
interface Pair {
  duplicate: Photo;
  original: Photo;
}
export interface DuplicateRelink {
  folders: { original: Folder; duplicate: Folder }[];
  photos: Pair[];
}

const PHOTO_REFERENCE = /(?:^|_)photo(?:_a|_b)?_id$/;
const FOLDER_REFERENCE = /(?:^|_)folder_id$/;
const DERIVED_TABLES = new Set([
  "advanced_exif_data",
  "duplicate_photo_fingerprints",
  "exif_data",
  "library_move_candidates",
  "library_refresh_jobs",
  "photo_sequence_suggestions",
]);
const MERGED_TABLES = new Set([
  "album_photos",
  "albums",
  "photo_tags",
  "photo_view_stats",
]);

function identifier(name: string) {
  return `"${name.replaceAll('"', '""')}"`;
}

// Some historical relations deliberately have no FK. Refuse to remove a row
// when a reference has no defined, lossless merge rule.
function hasUnmergeableReferences(db: Db, plan: DuplicateRelink) {
  const sqlite = db.$client;
  const ids = plan.photos.map(({ duplicate }) => duplicate.id);
  const folderIds = plan.folders.map(({ duplicate }) => duplicate.id);
  const tables = sqlite
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    )
    .all() as { name: string }[];
  for (const { name } of tables) {
    if (
      name === "photos" ||
      name === "folders" ||
      DERIVED_TABLES.has(name) ||
      MERGED_TABLES.has(name)
    ) {
      continue;
    }
    const columns = sqlite.pragma(`table_info(${identifier(name)})`) as {
      name: string;
      type: string;
    }[];
    for (const column of columns) {
      let references: number[] = [];
      if (FOLDER_REFERENCE.test(column.name)) {
        references = folderIds;
      } else if (
        PHOTO_REFERENCE.test(column.name) &&
        column.type === "INTEGER"
      ) {
        references = ids;
      }
      if (!references.length) {
        continue;
      }
      const related = sqlite.prepare(`SELECT 1 FROM ${identifier(name)}
        WHERE ${identifier(column.name)} IN (SELECT value FROM json_each(?)) LIMIT 1`);
      if (related.get(JSON.stringify(references))) {
        return true;
      }
    }
  }
  return false;
}

function conflicts<T>(left: T | null, right: T | null) {
  return left !== null && right !== null && left !== right;
}

export function inspectDuplicateRelink(
  db: Db,
  root: Folder,
  originals: Folder[],
  target: string,
  candidates: { photo: Photo; status: string; newPath: string }[]
): DuplicateRelink | undefined {
  const targetFolders = db
    .select()
    .from(folders)
    .where(libraryPathCondition(folders.path, target))
    .all();
  const byFolder = new Map(
    targetFolders.map((folder) => [importPathKey(folder.path), folder])
  );
  const byPath = new Map(
    db
      .select()
      .from(photos)
      .where(libraryPathCondition(photos.path, target))
      .all()
      .map((photo) => [importPathKey(photo.path), photo])
  );
  if (byPath.size !== candidates.length || byFolder.size !== originals.length) {
    return undefined;
  }
  const plan: DuplicateRelink = { folders: [], photos: [] };
  const folderIds = new Map<number, number>();
  for (const previous of originals) {
    const original = db
      .select()
      .from(folders)
      .where(eq(folders.id, previous.id))
      .get();
    if (!original || original.path !== previous.path) {
      return undefined;
    }
    const key = importPathKey(
      path.join(target, path.relative(root.path, original.path))
    );
    const duplicate = byFolder.get(key);
    if (
      !duplicate ||
      conflicts(original.appearanceColor, duplicate.appearanceColor) ||
      conflicts(original.appearanceIcon, duplicate.appearanceIcon) ||
      (original.displayName !== duplicate.displayName &&
        original.displayName !== path.basename(original.path) &&
        duplicate.displayName !== path.basename(duplicate.path))
    ) {
      return undefined;
    }
    folderIds.set(original.id, duplicate.id);
    plan.folders.push({ original, duplicate });
  }
  for (const { photo: original, status, newPath } of candidates) {
    const duplicate = byPath.get(importPathKey(newPath));
    if (
      status !== "matched" ||
      !duplicate ||
      original.deletedAt !== null ||
      duplicate.deletedAt !== null ||
      original.sourceHash !== duplicate.sourceHash ||
      original.sourceHashVersion !== duplicate.sourceHashVersion ||
      duplicate.sourceHashFileRevision !== duplicate.fileRevision ||
      original.folderId === null ||
      folderIds.get(original.folderId) !== duplicate.folderId ||
      duplicate.cullFavoriteOwner
    ) {
      return undefined;
    }
    plan.photos.push({ original, duplicate });
  }
  const collapsed = new Set(folderIds.values());
  if (
    db
      .select()
      .from(folders)
      .all()
      .some(
        (folder) =>
          folder.parentId !== null &&
          collapsed.has(folder.parentId) &&
          !containsLibraryPath(target, folder.path)
      )
  ) {
    return undefined;
  }
  return hasUnmergeableReferences(db, plan) ? undefined : plan;
}

export async function backupDuplicateRelink(db: Db) {
  const sqlite = db.$client;
  // Memory-backed fixtures have no persistent catalogue to back up.
  if (sqlite.memory) {
    return;
  }
  const directory = path.join(path.dirname(sqlite.name), "backups");
  await fs.mkdir(directory, { recursive: true });
  await sqlite.backup(
    path.join(directory, `pre-folder-merge-${Date.now()}-${randomUUID()}.db`)
  );
}

export function mergeDuplicateRelink(db: Db, plan: DuplicateRelink) {
  const sqlite = db.$client;
  const tags = sqlite.prepare(`
    INSERT INTO photo_tags(photo_id,tag_id,confidence,origin,is_confirmed,user_confirmed)
    SELECT @keep, tag_id, confidence, origin, is_confirmed, user_confirmed
    FROM photo_tags WHERE photo_id=@drop AND tag_id IS NOT NULL
    ON CONFLICT(photo_id,tag_id) DO UPDATE SET
      confidence=coalesce(max(photo_tags.confidence,excluded.confidence),photo_tags.confidence,excluded.confidence),
      origin=CASE WHEN photo_tags.origin='manual' OR excluded.origin='manual' THEN 'manual' ELSE 'auto' END,
      is_confirmed=max(photo_tags.is_confirmed,excluded.is_confirmed),
      user_confirmed=max(photo_tags.user_confirmed,excluded.user_confirmed)
  `);
  const album = sqlite.prepare(`
    INSERT INTO album_photos(album_id,photo_id,sort_order)
    SELECT album_id,@keep,sort_order FROM album_photos WHERE photo_id=@drop AND album_id IS NOT NULL
    ON CONFLICT(album_id,photo_id) DO NOTHING
  `);
  const cover = sqlite.prepare(
    "UPDATE albums SET cover_photo_id=@keep WHERE cover_photo_id=@drop"
  );
  const views = sqlite.prepare(`
    INSERT INTO photo_view_stats(photo_id,view_count,last_viewed_at,wander_shown_count,last_wandered_at)
    SELECT @keep,view_count,last_viewed_at,wander_shown_count,last_wandered_at FROM photo_view_stats WHERE photo_id=@drop
    ON CONFLICT(photo_id) DO UPDATE SET
      view_count=photo_view_stats.view_count+excluded.view_count,
      wander_shown_count=photo_view_stats.wander_shown_count+excluded.wander_shown_count,
      last_viewed_at=max(coalesce(photo_view_stats.last_viewed_at,excluded.last_viewed_at),coalesce(excluded.last_viewed_at,photo_view_stats.last_viewed_at)),
      last_wandered_at=max(coalesce(photo_view_stats.last_wandered_at,excluded.last_wandered_at),coalesce(excluded.last_wandered_at,photo_view_stats.last_wandered_at))
  `);
  for (const { original, duplicate } of plan.photos) {
    const args = { keep: original.id, drop: duplicate.id };
    tags.run(args);
    album.run(args);
    cover.run(args);
    views.run(args);
    if (duplicate.isFavorite && !original.isFavorite) {
      db.update(photos)
        .set({ isFavorite: true })
        .where(eq(photos.id, original.id))
        .run();
    }
    db.delete(photos).where(eq(photos.id, duplicate.id)).run();
  }
  for (const { original, duplicate } of plan.folders) {
    db.update(folders)
      .set({
        appearanceColor: original.appearanceColor ?? duplicate.appearanceColor,
        appearanceIcon: original.appearanceIcon ?? duplicate.appearanceIcon,
        displayName:
          original.displayName === path.basename(original.path) &&
          duplicate.displayName !== path.basename(duplicate.path)
            ? duplicate.displayName
            : original.displayName,
      })
      .where(eq(folders.id, original.id))
      .run();
    db.delete(folders).where(eq(folders.id, duplicate.id)).run();
  }
}
