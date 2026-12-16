import { and, eq, gt, gte, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { getDatabase } from "@/db";
import { photos } from "@/db/schema";
import {
  aiSourceReady,
  type PhotoWorkVersion,
  photoWorkVersionColumns,
  photoWorkVersionMatch,
} from "./photo-version";

export const EMBEDDING_MAX_ATTEMPTS = 4;

export const embeddingRefreshFailed = and(
  eq(photos.isAiProcessed, false),
  isNotNull(photos.embeddingRefreshFileRevision),
  eq(photos.embeddingRefreshFileRevision, photos.fileRevision),
  gte(photos.embeddingRefreshAttempts, EMBEDDING_MAX_ATTEMPTS)
);

export const resetEmbeddingRefreshRetry = {
  embeddingRefreshAttempts: 0,
  embeddingRefreshFileRevision: null,
  embeddingRefreshRetryAt: 0,
};

type RefreshDatabase = ReturnType<typeof getDatabase>;
interface EmbeddingRetryState {
  attempts: number;
  retryAt: number;
  retryFileRevision: number | null;
}

type EmbeddingRetryRow = PhotoWorkVersion & EmbeddingRetryState;

export const GIF_INDEX_VERSION = 1;
export const needsGifEmbeddingUpgrade = and(
  eq(photos.isAiProcessed, true),
  gt(photos.animationFrameCount, 1),
  or(
    isNull(photos.animationIndexVersion),
    lt(photos.animationIndexVersion, GIF_INDEX_VERSION)
  )
);
export const pendingEmbedding = and(
  aiSourceReady,
  or(eq(photos.isAiProcessed, false), needsGifEmbeddingUpgrade)
);
const retryColumns = {
  attempts: photos.embeddingRefreshAttempts,
  retryAt: photos.embeddingRefreshRetryAt,
  retryFileRevision: photos.embeddingRefreshFileRevision,
};

export const embeddingRetryStateColumns = {
  ...photoWorkVersionColumns,
  animationFrameCount: photos.animationFrameCount,
  isAiProcessed: photos.isAiProcessed,
  ...retryColumns,
};

function attemptsForCurrentFile(
  row: EmbeddingRetryState & { fileRevision: number }
): number {
  return row.retryFileRevision === row.fileRevision ? row.attempts : 0;
}

export function planEmbeddingRetries(
  db: RefreshDatabase,
  now: number,
  deferredSources?: ReadonlyMap<number, number>
) {
  // The common case has no deferred paths and only a handful of failed
  // photos. Avoid materializing every pending photo on each scheduler tick.
  const retries = deferredSources?.size
    ? pendingEmbedding
    : and(pendingEmbedding, gt(photos.embeddingRefreshAttempts, 0));
  function* candidates() {
    let cursor = 0;
    while (true) {
      const page = db
        .select({
          id: photos.id,
          fileRevision: photos.fileRevision,
          ...retryColumns,
        })
        .from(photos)
        .where(and(retries, gt(photos.id, cursor)))
        .orderBy(photos.id)
        .limit(500)
        .all();
      yield* page;
      if (page.length < 500) {
        return;
      }
      cursor = page.at(-1)?.id ?? cursor;
    }
  }
  const excludePhotoIds = new Set<number>();
  let failedPhotoCount = 0;
  let retryAt = Number.POSITIVE_INFINITY;
  for (const row of candidates()) {
    const attempts = attemptsForCurrentFile(row);
    // A move can reach the filesystem before the catalogue watcher.
    const deferredRevision = deferredSources?.get(row.id);
    if (attempts >= EMBEDDING_MAX_ATTEMPTS) {
      failedPhotoCount++;
    } else if (attempts > 0 && row.retryAt > now) {
      retryAt = Math.min(retryAt, row.retryAt);
    } else if (
      deferredRevision === undefined ||
      deferredRevision !== row.fileRevision
    ) {
      continue;
    }
    excludePhotoIds.add(row.id);
  }
  return {
    excludePhotoIds,
    failedPhotoCount,
    hasWork: Boolean(
      db
        .select({ id: photos.id })
        .from(photos)
        .where(pendingEmbedding)
        .limit(1)
        .offset(excludePhotoIds.size)
        .get()
    ),
    retryAt: Number.isFinite(retryAt) ? retryAt : undefined,
  };
}

export function recordEmbeddingFailures(
  db: RefreshDatabase,
  failedRows: readonly EmbeddingRetryRow[],
  now: number
) {
  if (!failedRows.length || db !== getDatabase()) {
    return { newlyExhausted: 0, retryAt: undefined };
  }
  return db.transaction((tx) => {
    let newlyExhausted = 0;
    let retryAt = Number.POSITIVE_INFINITY;
    for (const row of failedRows) {
      const attempts = attemptsForCurrentFile(row) + 1;
      if (attempts > EMBEDDING_MAX_ATTEMPTS) {
        continue;
      }
      const exhausted = attempts === EMBEDDING_MAX_ATTEMPTS;
      const nextRetryAt = exhausted ? 0 : now + 1000 * 2 ** attempts;
      const result = tx
        .update(photos)
        .set({
          embeddingRefreshAttempts: attempts,
          embeddingRefreshFileRevision: row.fileRevision,
          embeddingRefreshRetryAt: nextRetryAt,
        })
        .where(
          and(
            photoWorkVersionMatch(row),
            pendingEmbedding,
            eq(photos.embeddingRefreshAttempts, row.attempts),
            eq(photos.embeddingRefreshRetryAt, row.retryAt),
            sql`${photos.embeddingRefreshFileRevision} IS ${row.retryFileRevision}`
          )
        )
        .run();
      if (result.changes === 0) {
        continue;
      }
      if (exhausted) {
        newlyExhausted++;
      } else {
        retryAt = Math.min(retryAt, nextRetryAt);
      }
    }
    return {
      newlyExhausted,
      retryAt: Number.isFinite(retryAt) ? retryAt : undefined,
    };
  });
}
