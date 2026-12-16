import { createHash } from "node:crypto";
import type { Table } from "@lancedb/lancedb";
import { and, eq, inArray } from "drizzle-orm";
import { getDatabase } from "@/db";
import { appSettings, photos } from "@/db/schema";
import {
  GIF_INDEX_VERSION,
  pendingEmbedding,
  resetEmbeddingRefreshRetry,
} from "./embedding-refresh-retries";
import { sampleIndexMetrics } from "./index-metrics";
import {
  type PhotoWorkVersion,
  photoWorkFileUnchanged,
  photoWorkVersionMatch,
} from "./photo-version";
import { addPendingAutoTagPhotoIds, getActiveEmbeddingRuntime } from "./state";

export interface EmbeddingRow extends Record<string, unknown> {
  content_revision: number;
  created_at: number;
  photo_id: number;
  vector: number[];
}

const SYSTEM_FAILURE =
  /ENOSPC|EBUSY|EMFILE|EACCES|EPERM|EIO|EROFS|disk full|no space|access denied|permission denied|I\/O error|database.*(closed|unavailable)/i;
export const pendingWriteKey = "ai.pendingEmbeddingWrite";

interface WriteSnapshot extends PhotoWorkVersion {
  animationFrameCount: number | null;
  createdAt: number;
  isAiProcessed: boolean | null;
}

function pathHash(path: string) {
  return createHash("sha256").update(path).digest("hex");
}

export function journalEmbeddingWrite(runId: number, rows: WriteSnapshot[]) {
  const db = getDatabase();
  const value = JSON.stringify({
    runId,
    fingerprint: getActiveEmbeddingRuntime()?.fingerprint,
    rows: rows.map(
      ({
        path,
        id,
        fileRevision,
        contentRevision,
        analysisGeneration,
        sourceSize,
        sourceMtimeMs,
        sourceCtimeMs,
        createdAt,
        isAiProcessed,
        animationFrameCount,
      }) => ({
        pathHash: pathHash(path),
        id,
        fileRevision,
        contentRevision,
        analysisGeneration,
        sourceSize,
        sourceMtimeMs,
        sourceCtimeMs,
        createdAt,
        isAiProcessed,
        animationFrameCount,
      })
    ),
  });
  db.transaction((tx) => {
    tx.insert(appSettings)
      .values({ key: pendingWriteKey, value })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value, updatedAt: Date.now() },
      })
      .run();
    const ids = rows.filter((r) => !r.isAiProcessed).map((r) => r.id);
    if (ids.length) {
      tx.update(photos)
        .set({ embeddingRevision: -1 })
        .where(and(inArray(photos.id, ids), eq(photos.isAiProcessed, false)))
        .run();
    }
  });
}

// Only a single matching write, file snapshot, generation and model can finish
// the interrupted SQLite transaction. Other rows remain eligible for inference.
export async function checkPendingWrite(table: Table, current: () => boolean) {
  const db = getDatabase();
  const pending = db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, pendingWriteKey))
    .get();
  if (!(pending && current())) {
    return;
  }
  const { fingerprint, rows } = JSON.parse(pending.value) as {
    fingerprint: string;
    rows: (Omit<WriteSnapshot, "path"> & { pathHash: string })[];
  };
  const ids = rows.map((r) => r.id).filter(Number.isSafeInteger);
  if (!ids.length || ids.length > 500) {
    throw new Error("Invalid embedding checkpoint");
  }
  const found = await table
    .query()
    .where(filter(ids))
    .select(["photo_id", "content_revision", "created_at"])
    .toArray();
  if (!current()) {
    return;
  }
  const paths = new Map(
    db
      .select({ id: photos.id, path: photos.path })
      .from(photos)
      .where(inArray(photos.id, ids))
      .all()
      .map((r) => [r.id, r.path])
  );
  const eligible = await mapLimited(rows, async (row) => {
    const matches = found.filter((r) => Number(r.photo_id) === row.id);
    const path = paths.get(row.id);
    if (
      !path ||
      pathHash(path) !== row.pathHash ||
      matches.length !== 1 ||
      Number(matches[0].content_revision) !== row.contentRevision ||
      Number(matches[0].created_at) !== row.createdAt
    ) {
      return;
    }
    const version = { ...row, path };
    if (await photoWorkFileUnchanged(version)) {
      return version;
    }
  });
  if (!current()) {
    return;
  }
  const restored = db.transaction((tx) => {
    const confirmed: number[] = [];
    for (const row of eligible) {
      if (
        !(row && fingerprint) ||
        fingerprint !== getActiveEmbeddingRuntime()?.fingerprint
      ) {
        continue;
      }
      const result = tx
        .update(photos)
        .set({
          isAiProcessed: true,
          embeddingRevision: row.contentRevision,
          ...((row.animationFrameCount ?? 0) > 1 && {
            animationIndexVersion: GIF_INDEX_VERSION,
          }),
          ...resetEmbeddingRefreshRetry,
        })
        .where(
          and(
            photoWorkVersionMatch(row),
            pendingEmbedding,
            eq(photos.isAiProcessed, Boolean(row.isAiProcessed))
          )
        )
        .run();
      if (result.changes) {
        confirmed.push(row.id);
      }
    }
    tx.delete(appSettings).where(eq(appSettings.key, pendingWriteKey)).run();
    return confirmed;
  });
  addPendingAutoTagPhotoIds(restored);
  console.info("[AI] Interrupted write", {
    expected: ids.length,
    restored: restored.length,
  });
}
function filter(ids: number[]) {
  return `photo_id IN (${ids.join(",")})`;
}

export async function mapLimited<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, items.length) }, async () => {
      while (cursor < items.length) {
        const i = cursor++;
        results[i] = await fn(items[i]);
      }
    })
  );
  return results;
}

// The indexer is the only producer. Other operations can remove rows, so a
// positive projection means upsert, never assume the row still exists.
export class EmbeddingWriter {
  private existing?: Set<number>;
  private readonly duplicates = new Set<number>();
  private readonly table: Table;
  constructor(table: Table, empty: boolean) {
    this.table = table;
    if (empty) {
      this.existing = new Set();
    }
  }

  private async project() {
    if (this.existing) {
      return this.existing;
    }
    const existing = new Set<number>();
    for (const row of await this.table.query().select(["photo_id"]).toArray()) {
      const id = Number(row.photo_id);
      if (existing.has(id)) {
        this.duplicates.add(id);
      }
      existing.add(id);
    }
    this.existing = existing;
    return existing;
  }

  async write(rows: EmbeddingRow[], upgrade: boolean, failed: Set<number>) {
    const existing = upgrade ? undefined : await this.project();
    const duplicates = rows
      .filter((row) => this.duplicates.has(row.photo_id))
      .map((row) => row.photo_id);
    if (duplicates.length) {
      const start = performance.now();
      await this.table.delete(filter(duplicates));
      sampleIndexMetrics({ deleteMs: performance.now() - start });
      for (const id of duplicates) {
        this.duplicates.delete(id);
      }
    }
    const insert = existing && rows.every((row) => !existing.has(row.photo_id));
    for (const row of rows) {
      existing?.add(row.photo_id);
    }
    return this.commit(rows, Boolean(insert), failed, 0);
  }

  private async commit(
    rows: EmbeddingRow[],
    insert: boolean,
    failed: Set<number>,
    depth: number
  ): Promise<EmbeddingRow[]> {
    const started = performance.now();
    try {
      if (insert) {
        await this.table.add(rows);
      } else {
        await this.table
          .mergeInsert("photo_id")
          .whenMatchedUpdateAll()
          .whenNotMatchedInsertAll()
          .execute(rows);
      }
      return rows;
    } catch (error) {
      if (SYSTEM_FAILURE.test(String(error))) {
        throw error;
      }
      // An add may have committed before returning an error. Never retry add.
      if (insert) {
        const seen = await this.table
          .query()
          .where(filter(rows.map((r) => r.photo_id)))
          .select(["photo_id", "created_at", "content_revision"])
          .toArray();
        const committed = rows.filter((row) =>
          seen.some(
            (r) =>
              Number(r.photo_id) === row.photo_id &&
              Number(r.created_at) === row.created_at &&
              Number(r.content_revision) === row.content_revision
          )
        );
        const missing = rows.filter((row) => !committed.includes(row));
        if (!missing.length) {
          return committed;
        }
        return [
          ...committed,
          ...(await this.commit(missing, false, failed, depth + 1)),
        ];
      }
      if (rows.length === 1) {
        if (!depth) {
          return this.commit(rows, false, failed, 1);
        }
        failed.add(rows[0].photo_id);
        return [];
      }
      if (depth >= 7) {
        throw error;
      }
      const mid = Math.floor(rows.length / 2);
      return [
        ...(await this.commit(rows.slice(0, mid), false, failed, depth + 1)),
        ...(await this.commit(rows.slice(mid), false, failed, depth + 1)),
      ];
    } finally {
      sampleIndexMetrics({
        [insert ? "addMs" : "mergeMs"]: Math.round(performance.now() - started),
      });
    }
  }
}
