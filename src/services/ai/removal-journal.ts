import { randomUUID } from "node:crypto";
import { eq, inArray, like } from "drizzle-orm";
import { getDatabase } from "@/db";
import { appSettings, photos } from "@/db/schema";
import { idBatches } from "../library-batches";

type Library = ReturnType<typeof getDatabase>;
type Remove = (ids: number[]) => Promise<void>;
const prefix = "ai.removedVectors.";
const active = new Set<string>();

// Enqueue in the same SQLite transaction as the catalogue deletion. Never
// replay a deletion for an id that now exists (including Recently Deleted).
export function queueVectorRemoval(db: Library, ids: number[]) {
  for (const batch of idBatches(ids)) {
    db.insert(appSettings)
      .values({ key: prefix + randomUUID(), value: JSON.stringify(batch) })
      .run();
  }
}

export async function drainVectorRemovals(
  db: Library,
  removePhotos: Remove,
  removeColors: Remove,
  current: () => boolean = () => true
) {
  const valid = () => current() && db === getDatabase();
  if (!valid()) {
    return;
  }
  const jobs = db
    .select({ key: appSettings.key })
    .from(appSettings)
    .where(like(appSettings.key, `${prefix}%`))
    .all();
  for (const { key } of jobs) {
    if (!valid()) {
      return;
    }
    if (active.has(key)) {
      continue;
    }
    const job = db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, key))
      .get();
    if (!job) {
      continue;
    }
    active.add(key);
    try {
      const ids = parseIds(job.value);
      const retained = new Set(
        db
          .select({ id: photos.id })
          .from(photos)
          .where(inArray(photos.id, ids))
          .all()
          .map((row) => row.id)
      );
      const removed = ids.filter((id) => !retained.has(id));
      if (removed.length) {
        await removePhotos(removed);
        if (!valid()) {
          return;
        }
        await removeColors(removed);
      }
      if (!valid()) {
        return;
      }
      db.delete(appSettings).where(eq(appSettings.key, key)).run();
    } catch {
      console.warn("[AI] Removed vector cleanup deferred until next startup");
      return;
    } finally {
      active.delete(key);
    }
  }
}

function parseIds(value: string): number[] {
  const ids = JSON.parse(value);
  if (
    !Array.isArray(ids) ||
    ids.length > 500 ||
    !ids.every((id) => Number.isSafeInteger(id) && id > 0)
  ) {
    throw new Error("Invalid removal batch");
  }
  return ids;
}
