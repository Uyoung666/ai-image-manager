import { fork } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { and, eq, inArray, sql } from "drizzle-orm";
import { app } from "electron";
import { getDatabase } from "@/db";
import { appSettings, photos } from "@/db/schema";
import { recordAiFailure } from "@/services/ai-failure-diagnostics";
import { captureWorkerOutput } from "@/services/diagnostics/worker-output";
import {
  isEmbeddingProviderError,
  shutdownPool,
} from "@/services/embed-worker-pool";
import { invalidateVectorSearch } from "@/services/search-revision";
import { getSetting } from "@/services/settings-manager";
import { trackChildProcess } from "@/services/tracked-child-processes";
import { getDataPath } from "@/utils/data-path";
import { BATCH_SIZE, WORKER_TIMEOUT } from "./constants";
import { summarizeEmbeddingFailures } from "./embedding-failures";
import {
  embeddingRetryStateColumns,
  GIF_INDEX_VERSION,
  pendingEmbedding,
  recordEmbeddingFailures,
  resetEmbeddingRefreshRetry,
} from "./embedding-refresh-retries";
import {
  checkPendingWrite,
  type EmbeddingRow,
  EmbeddingWriter,
  journalEmbeddingWrite,
  mapLimited,
  pendingWriteKey,
} from "./embedding-writer";
import {
  finishIndexMetrics,
  sampleIndexMetrics,
  startIndexMetrics,
} from "./index-metrics";
import { getActiveEmbeddingWorkerAdapter } from "./model-config";
import { shouldPublishVectorFingerprint } from "./model-fingerprint";
import { ensureLocalModel } from "./model-loader";
import {
  capturePhotoWorkFile,
  photoWorkFileUnchanged,
  photoWorkVersionMatch,
} from "./photo-version";
import type { EmbedProgress, EmbedProgressCallback } from "./state";
import {
  _localModelPath,
  activeEmbeddingRunId,
  addPendingAutoTagPhotoIds,
  addWrittenPhotoIdsForRun,
  beginEmbeddingRun,
  clearWrittenPhotoIdsForRun,
  currentProgress,
  drainPendingAutoTagPhotoIds,
  finishEmbeddingRun,
  getActiveEmbeddingRuntime,
  getAiControlState,
  getWrittenPhotoIds,
  getWrittenPhotoIdsForRun,
  isAiIndexResetting,
  isCurrentEmbeddingRun,
  isEmbedding,
  isRunWritable,
  photoTable,
  poolCancelled,
  removePendingAutoTagPhotoIds,
  setCurrentProgress,
  setIsEmbedding,
  setLocalModelPath,
  setPoolCancelled,
  setWasAutoRepaired,
  setWrittenPhotoIds,
  wasAutoRepaired,
} from "./state";
import { batchSuggestTags, invalidateTagImageVectors } from "./tag-suggester";
import { runTemporaryEmbedWorker } from "./temporary-embed-worker";
import {
  cleanupOrphanVectors,
  deletePhotoVectors,
  ensureVectorIndex,
  initVectorDB,
  persistActiveVectorFingerprint,
  withVectorDbOperation,
} from "./vector-db";
import {
  createEmbeddingBatchRecovery,
  EmbeddingWorkerError,
  type EmbedWorkerResult as EmbedResult,
  embeddingWorkerError,
} from "./worker-failure";

function appendAiWorkerLog(message: string): void {
  try {
    const logDir = path.join(app.getPath("userData"), "logs");
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(
      path.join(logDir, "ai-worker.log"),
      `${new Date().toISOString()} ${message}\n`,
      { flag: "a" }
    );
  } catch {
    /* best-effort */
  }
}

function findWorkerScript(): string {
  if (app.isPackaged) {
    const unpacked = path.join(
      process.resourcesPath,
      "app.asar.unpacked",
      "scripts",
      "embed-worker.mjs"
    );
    if (fs.existsSync(unpacked)) {
      return unpacked;
    }
    const bundled = path.join(
      process.resourcesPath,
      "scripts",
      "embed-worker.mjs"
    );
    if (fs.existsSync(bundled)) {
      return bundled;
    }
  }
  const cwd = process.cwd();
  const candidate = path.join(cwd, "scripts", "embed-worker.mjs");
  if (fs.existsSync(candidate)) {
    return candidate;
  }
  const alt = path.join(app.getAppPath(), "scripts", "embed-worker.mjs");
  if (fs.existsSync(alt)) {
    return alt;
  }
  throw new Error("embed-worker.mjs not found");
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runEmbedBatch(
  batchPhotos: Array<{ id: number; path: string }>,
  modelPath: string,
  shouldStop: () => boolean
): Promise<EmbedResult[]> {
  const adapter = getActiveEmbeddingWorkerAdapter(modelPath);
  const workerScript = findWorkerScript();
  const cacheDir = path.join(getDataPath(), "thumbnails");
  appendAiWorkerLog(`[Batch Worker] spawn photos=${batchPhotos.length}`);
  let child: ReturnType<typeof fork>;
  try {
    child = trackChildProcess(
      fork(workerScript, [], { stdio: ["ignore", "pipe", "pipe", "ipc"] })
    );
  } catch (error) {
    throw embeddingWorkerError(getErrorMessage(error));
  }
  captureWorkerOutput(child, "embedder-worker");
  return runTemporaryEmbedWorker(child, {
    adapterId: adapter.adapterId,
    fingerprint: adapter.fingerprint,
    cacheDir,
    init: { adapter, execution: { provider: "cpu", intraOpNumThreads: 1 } },
    log: appendAiWorkerLog,
    onProgress: (message) => {
      const percent = Math.max(1, Math.min(99, Number(message.percent ?? 0)));
      setCurrentProgress({
        ...currentProgress,
        phase: "loading",
        currentFile: message.file ?? "SigLIP model",
        downloadPercent: Math.max(
          percent,
          currentProgress.downloadPercent ?? 0
        ),
      });
    },
    photos: batchPhotos,
    shouldStop,
    timeoutMs: WORKER_TIMEOUT,
  });
}

/**
 * Clean up partially embedded data when user cancels AI indexing.
 * Follows the same pattern as scan cancellation cleanup in listing.ts.
 */
export async function cleanupPartialEmbedding(
  runId = activeEmbeddingRunId
): Promise<void> {
  const ids =
    runId > 0
      ? [...getWrittenPhotoIdsForRun(runId)]
      : [...getWrittenPhotoIds()];
  if (ids.length === 0) {
    if (runId > 0) {
      clearWrittenPhotoIdsForRun(runId);
    }
    return;
  }

  const db = getDatabase();
  console.log(`[AI] Cleaning up ${ids.length} partially embedded photos`);

  // 1. Transaction: batch reset SQLite isAiProcessed flags
  const CHUNK_SIZE = 500;
  db.transaction(() => {
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const chunk = ids.slice(i, i + CHUNK_SIZE);
      db.update(photos)
        .set({ isAiProcessed: false, embeddingRevision: -1 })
        .where(inArray(photos.id, chunk))
        .run();
    }
  });

  // 2. Delete LanceDB vectors
  try {
    await deletePhotoVectors(ids);
  } catch {
    // The transaction above hides these rows. A subsequent run will project
    // their IDs and replace them, including a partial native delete.
    console.warn("[AI] Partial cleanup deferred to next embedding run");
  }
  removePendingAutoTagPhotoIds(ids);

  // 3. Clear tracked IDs
  // Note: Thumbnail files are preserved — they were generated during import,
  // not during AI indexing. Deleting them would cause unnecessary regeneration.
  if (runId > 0) {
    clearWrittenPhotoIdsForRun(runId);
  } else {
    setWrittenPhotoIds(new Set());
  }

  console.log(`[AI] Cleanup complete: ${ids.length} photos reverted`);
}

const embeddingTasks = new Set<Promise<number>>();
let activeFailureExclusions: Set<number> | undefined;

interface EmbedOptions {
  excludePhotoIds?: ReadonlySet<number>;
  onCompleted?: (retryAt?: number) => void;
  onSourceChanged?: (id: number, fileRevision: number) => void;
}

/** A retry requested during inference supersedes that run's failure outcome. */
export function ignoreActiveEmbeddingFailure(photoId: number): void {
  activeFailureExclusions?.add(photoId);
}

export function embedAllPhotos(
  onProgress?: EmbedProgressCallback,
  options?: EmbedOptions
): Promise<number> {
  let last = Number.NEGATIVE_INFINITY;
  let phase: EmbedProgress["phase"] | undefined;
  const task = runEmbedding((progress) => {
    if (
      phase !== progress.phase ||
      performance.now() - last >= 200 ||
      progress.phase === "error" ||
      getAiControlState() !== "running" ||
      progress.processed === progress.total
    ) {
      last = performance.now();
      phase = progress.phase;
      onProgress?.(progress);
    }
  }, options);
  embeddingTasks.add(task);
  task.then(
    () => embeddingTasks.delete(task),
    () => embeddingTasks.delete(task)
  );
  return task;
}

export async function waitForEmbeddingTasks(): Promise<void> {
  await Promise.allSettled([...embeddingTasks]);
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Embedding orchestration preserves cancellation, recovery, persistence, and auto-tagging lifecycle in one transaction-like flow.
async function runEmbedding(
  onProgress?: EmbedProgressCallback,
  options?: EmbedOptions
): Promise<number> {
  // Atomically guard against concurrent calls
  if (getAiControlState() !== "idle" || isEmbedding || isAiIndexResetting) {
    console.warn(
      `[AI] embedAllPhotos skipped because controlState=${getAiControlState()}, indexResetting=${isAiIndexResetting}`
    );
    return 0;
  }
  const shouldResetPool = poolCancelled;
  const runId = beginEmbeddingRun();
  startIndexMetrics();
  const failureExclusions = new Set<number>();
  activeFailureExclusions = failureExclusions;
  const shouldStopRun = () => !isRunWritable(runId) || poolCancelled;
  let didFinishCurrentRun = false;
  let diagnosticStage = "database";
  let diagnosticError: unknown;
  let diagnosticProgress: EmbedProgress | undefined;
  let gpuRequested: boolean | null = null;
  let gpuFallbackAttempted = false;
  const finishRun = (nextState: "idle" | "paused") => {
    const finished = finishEmbeddingRun(runId, nextState);
    didFinishCurrentRun = didFinishCurrentRun || finished;
    return finished;
  };
  const settleStoppedRun = async (processedCount = 0) => {
    if (isCurrentEmbeddingRun(runId) && getAiControlState() === "cancelling") {
      await cleanupPartialEmbedding(runId);
      finishRun("idle");
      shutdownPool();
      return 0;
    }
    if (isCurrentEmbeddingRun(runId) && getAiControlState() === "pausing") {
      finishRun("paused");
      shutdownPool();
    }
    return processedCount;
  };

  // Reset the per-session tracking set so cancellations only affect this run.
  setWrittenPhotoIds(new Set());

  // Allow previous cancelled pool to fully settle before starting fresh.
  // Explicitly destroy the old pool so initWorkerPool doesn't short-circuit
  // and reuse stale slots — which could cause duplicate embeddings or
  // inconsistent state after a rapid stop→start cycle.
  if (shouldResetPool) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    try {
      shutdownPool();
    } catch {
      // pool may not have been started
    }
    // Reset the cancel flag so the fallback path is not blocked if pool init fails
    setPoolCancelled(false);
  }

  // Detect if this embedding was triggered by auto-repair of corrupted vector DB
  const isAutoRepair = wasAutoRepaired;
  if (isAutoRepair) {
    console.log("[AI] embedAllPhotos: running in auto-repair context");
    // Clear the flag so subsequent calls don't show repair reason
    setWasAutoRepaired(false);
  }

  try {
    const db = getDatabase();

    // Check that the worker script exists before starting
    diagnosticStage = "worker-script";
    try {
      const workerScript = findWorkerScript();
      console.log(`[AI] Embed worker found: ${workerScript}`);
    } catch (err: unknown) {
      diagnosticError = err;
      setCurrentProgress({
        processed: 0,
        total: 0,
        phase: "error",
        currentFile: "",
        downloadPercent: undefined,
        error: `嵌入 Worker 脚本未找到: ${getErrorMessage(err)}`,
      });
      onProgress?.(currentProgress);
      finishRun("idle");
      return 0;
    }

    setCurrentProgress({
      processed: 0,
      total: 0,
      phase: isAutoRepair ? "repairing" : "loading",
      currentFile: "",
      downloadPercent: 0,
      loadingStartedAt: Date.now(),
      repairReason: isAutoRepair
        ? "向量数据库损坏已自动修复，正在重新索引所有照片"
        : undefined,
    });
    onProgress?.(currentProgress);

    // Ensure model path is resolved (worker needs the local model path)
    diagnosticStage = "model-resolution";
    const modelPath = _localModelPath ?? (await ensureLocalModel());
    if (!_localModelPath) {
      setLocalModelPath(modelPath);
    }
    if (shouldStopRun()) {
      return await settleStoppedRun(0);
    }

    diagnosticStage = "vector-database";
    await initVectorDB();
    if (shouldStopRun()) {
      return await settleStoppedRun(0);
    }

    if (!photoTable) {
      setCurrentProgress({
        processed: 0,
        total: 0,
        phase: "error",
        currentFile: "",
        downloadPercent: undefined,
        error: "向量数据库初始化失败",
      });
      onProgress?.(currentProgress);
      finishRun("idle");
      return 0;
    }

    await persistActiveVectorFingerprint("fresh-build", "building");

    // Repair: detect orphaned isAiProcessed flags from previous worker crashes.
    const processedRow = db
      .select({ count: sql<number>`count(*)` })
      .from(photos)
      .where(eq(photos.isAiProcessed, true))
      .get();

    const totalRow = db
      .select({ count: sql<number>`count(*)` })
      .from(photos)
      .where(eq(photos.mediaType, "image"))
      .get();

    const totalPhotos: number = totalRow?.count ?? 0;
    let processedCount: number = processedRow?.count ?? 0;

    const runTable = photoTable;
    const fingerprint = getActiveEmbeddingRuntime()?.fingerprint;
    const sameTable = () =>
      photoTable === runTable &&
      db === getDatabase() &&
      fingerprint === getActiveEmbeddingRuntime()?.fingerprint;
    let vectorCount = await withVectorDbOperation(() => runTable.countRows());

    console.log(
      `[AI] DB state: ${totalPhotos} total photos, ${processedCount} processed, ${vectorCount} vectors`
    );

    // Count non-deleted photos for orphan detection (soft-deleted photos still have vectors)
    const nonDeletedRow = db
      .select({ count: sql<number>`count(*)` })
      .from(photos)
      .where(sql`${photos.deletedAt} IS NULL AND ${photos.mediaType} = 'image'`)
      .get();
    const nonDeletedCount: number = nonDeletedRow?.count ?? 0;

    if (vectorCount > nonDeletedCount) {
      const softDeletedIds = db
        .select({ id: photos.id })
        .from(photos)
        .where(sql`${photos.deletedAt} IS NOT NULL`)
        .all()
        .map((p) => p.id);
      const removed = await cleanupOrphanVectors(softDeletedIds);
      if (removed > 0) {
        vectorCount = await withVectorDbOperation(() => runTable.countRows());
      }
    }

    // Re-queue photos flagged as processed but missing from LanceDB. This
    // happens when a previous worker run failed mid-batch — SQLite still has
    // isAiProcessed=true on photos whose vectors never landed in LanceDB.
    if (vectorCount < processedCount) {
      try {
        const lanceRows = (await withVectorDbOperation(() =>
          runTable.query().select(["photo_id"]).toArray()
        )) as Array<{ photo_id: number }>;
        const lanceIds = new Set(lanceRows.map((r) => r.photo_id));
        const processedIds = db
          .select({ id: photos.id })
          .from(photos)
          .where(
            sql`${photos.isAiProcessed} = 1 AND ${photos.deletedAt} IS NULL`
          )
          .all()
          .map((r) => r.id);
        const missing = processedIds.filter((id) => !lanceIds.has(id));
        if (missing.length > 0) {
          console.log(
            `[AI] Re-queuing ${missing.length} photos missing from LanceDB`
          );
          const CHUNK = 500;
          for (let i = 0; i < missing.length; i += CHUNK) {
            const chunk = missing.slice(i, i + CHUNK);
            db.update(photos)
              .set({ isAiProcessed: false, embeddingRevision: -1 })
              .where(sql`${photos.id} IN (${sql.raw(chunk.join(","))})`)
              .run();
          }
        }
      } catch (err: unknown) {
        console.warn(
          `[AI] Could not check LanceDB for missing vectors: ${getErrorMessage(err)}`
        );
      }
    }

    await withVectorDbOperation(() =>
      checkPendingWrite(runTable, () => sameTable() && isRunWritable(runId))
    );
    let writer = new EmbeddingWriter(runTable, vectorCount === 0);
    const pendingIds: number[] = [];
    const upgrades: number[] = [];
    let cursor = 0;
    while (!shouldStopRun() && db === getDatabase()) {
      const page = db
        .select({ id: photos.id, done: photos.isAiProcessed })
        .from(photos)
        .where(and(pendingEmbedding, sql`${photos.id} > ${cursor}`))
        .orderBy(photos.id)
        .limit(500)
        .all();
      for (const row of page) {
        cursor = row.id;
        if (options?.excludePhotoIds?.has(row.id)) {
          continue;
        }
        if (!row.done) {
          pendingIds.push(row.id);
        } else if (upgrades.length < 12) {
          upgrades.push(row.id);
        }
      }
      if (page.length < 500) {
        break;
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const ids = pendingIds.length ? pendingIds : upgrades;
    const total = ids.length;
    if (shouldStopRun() || db !== getDatabase()) {
      return await settleStoppedRun();
    }
    let processed = 0;

    const photoFailures = new Map<number, EmbedResult>();
    const persistenceFailures = new Set<number>();
    let superseded = false;
    function recordResults(results: EmbedResult[]): void {
      for (const result of results) {
        if (result.error) {
          photoFailures.set(result.id, { ...result, vector: undefined });
        } else {
          photoFailures.delete(result.id);
        }
      }
    }

    if (!total) {
      // Recovery (or pause after the last commit) can leave only tagging work.
      processedCount =
        db
          .select({ count: sql<number>`count(*)` })
          .from(photos)
          .where(eq(photos.isAiProcessed, true))
          .get()?.count ?? 0;
    }

    const loadPage = (offset: number) =>
      db
        .select(embeddingRetryStateColumns)
        .from(photos)
        .where(
          and(
            inArray(photos.id, ids.slice(offset, offset + 500)),
            pendingEmbedding,
            eq(photos.isAiProcessed, !pendingIds.length)
          )
        )
        .orderBy(photos.id)
        .all();
    type PhotoPage = ReturnType<typeof loadPage>;
    const versions = new Map<number, PhotoPage[number]>();
    const animations = new Set<number>();
    const pageActive = () => !shouldStopRun() && sameTable();
    function releasePage(page: PhotoPage) {
      for (const { id } of page) {
        if (!(photoFailures.has(id) || persistenceFailures.has(id))) {
          versions.delete(id);
        }
      }
    }
    async function* pages() {
      for (let offset = 0; offset < ids.length; offset += 500) {
        if (!pageActive()) {
          return;
        }
        const page = loadPage(offset);
        if (page.length < Math.min(500, ids.length - offset)) {
          superseded = true;
        }
        await mapLimited(page, capturePhotoWorkFile);
        if (shouldStopRun() || db !== getDatabase()) {
          return;
        }
        for (const row of page) {
          versions.set(row.id, row);
          if ((row.animationFrameCount ?? 0) > 1) {
            animations.add(row.id);
          }
        }
        yield page;
        releasePage(page);
      }
    }
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Version checks, Lance writes and SQLite completion are coordinated in one operation.
    async function persistEmbedResults(
      results: EmbedResult[]
    ): Promise<number> {
      const table = photoTable;
      if (!(isRunWritable(runId) && table) || db !== getDatabase()) {
        return 0;
      }
      const started = performance.now();
      if (!(sameTable() && results.length)) {
        return 0;
      }
      const current = db
        .select(embeddingRetryStateColumns)
        .from(photos)
        .where(
          and(
            inArray(
              photos.id,
              results.map((r) => r.id)
            ),
            pendingEmbedding
          )
        )
        .all();
      const records: EmbeddingRow[] = [];
      for (const { id, vector } of results) {
        const version = versions.get(id);
        if (!(version && vector?.length)) {
          continue;
        }
        if (
          !current.some(
            (row) =>
              row.id === id &&
              row.path === version.path &&
              row.analysisGeneration === version.analysisGeneration &&
              row.fileRevision === version.fileRevision &&
              row.contentRevision === version.contentRevision &&
              row.isAiProcessed === version.isAiProcessed
          )
        ) {
          superseded = true;
          continue;
        }
        records.push({
          photo_id: id,
          vector,
          created_at: Date.now(),
          content_revision: version.contentRevision,
        });
      }
      if (!records.length) {
        return 0;
      }
      journalEmbeddingWrite(
        runId,
        records.flatMap((r) => {
          const version = versions.get(r.photo_id);
          return version ? [{ ...version, createdAt: r.created_at }] : [];
        })
      );
      const read = performance.now();
      invalidateVectorSearch();
      const written = await writer.write(
        records,
        Boolean(versions.get(records[0].photo_id)?.isAiProcessed),
        persistenceFailures
      );
      const checked = performance.now();
      const unchanged = new Set<number>();
      await mapLimited(written, async (record) => {
        const version = versions.get(record.photo_id);
        if (version && (await photoWorkFileUnchanged(version))) {
          unchanged.add(record.photo_id);
        } else if (version) {
          options?.onSourceChanged?.(version.id, version.fileRevision);
        }
      });
      const commit = performance.now();
      if (!sameTable()) {
        return 0;
      }
      const rejected: typeof records = [];
      const persistedIds = db.transaction((tx) => {
        const ids: number[] = [];
        for (const record of written) {
          const version = versions.get(record.photo_id);
          if (
            version &&
            unchanged.has(record.photo_id) &&
            isRunWritable(runId) &&
            tx
              .update(photos)
              .set({
                isAiProcessed: true,
                embeddingRevision: record.content_revision,
                ...((version.animationFrameCount ?? 0) > 1 && {
                  animationIndexVersion: GIF_INDEX_VERSION,
                }),
                ...resetEmbeddingRefreshRetry,
              })
              .where(photoWorkVersionMatch(version))
              .run().changes === 1
          ) {
            ids.push(record.photo_id);
          } else {
            superseded = true;
            if (!version?.isAiProcessed) {
              rejected.push(record);
            }
          }
        }
        tx.delete(appSettings)
          .where(eq(appSettings.key, pendingWriteKey))
          .run();
        return ids;
      });
      sampleIndexMetrics(
        {
          sqliteReadMs: Math.round(read - started),
          sourceCheckMs: Math.round(commit - checked),
          sqliteCommitMs: Math.round(performance.now() - commit),
        },
        persistedIds.length
      );
      if (rejected.length > 0) {
        await table
          .delete(
            rejected
              .map(
                (record) =>
                  "(photo_id = " +
                  record.photo_id +
                  " AND content_revision = " +
                  record.content_revision +
                  ")"
              )
              .join(" OR ")
          )
          .catch(() => undefined);
      }
      invalidateVectorSearch();
      // A completed GIF upgrade replaces a valid searchable row. Keep it on a provider retry.
      addWrittenPhotoIdsForRun(
        runId,
        persistedIds.filter((id) => !versions.get(id)?.isAiProcessed)
      );
      invalidateTagImageVectors(persistedIds);
      addPendingAutoTagPhotoIds(persistedIds);

      return persistedIds.length;
    }

    async function persistBatch(results: EmbedResult[]): Promise<number> {
      recordResults(results);
      const preflight = performance.now();
      const checks = await mapLimited(results, async (result) => {
        const version = versions.get(result.id);
        if (!(version && result.vector?.length)) {
          return false;
        }
        if (await photoWorkFileUnchanged(version)) {
          return true;
        }
        superseded = true;
        options?.onSourceChanged?.(version.id, version.fileRevision);
        return false;
      });
      sampleIndexMetrics({ sourcePrecheckMs: performance.now() - preflight });
      const ready = results.filter((_, i) => checks[i]);
      if (!ready.length) {
        return 0;
      }
      return withVectorDbOperation(() => persistEmbedResults(ready), {
        kind: "embedding",
        count: results.length,
      });
    }

    if (total) {
      console.log(
        `[AI] Starting embedding for ${total} photos via Worker Pool`
      );
    }

    // Use persistent worker pool
    let poolReady = false;
    const useGPU = getSetting("gpu.enabled") === "true";
    gpuRequested = useGPU;
    diagnosticStage = "embedding";
    async function runPoolEmbedding(
      attemptUseGPU: boolean
    ): Promise<number | null> {
      const { initWorkerPool, embedWithPool, getPoolInitProgress } =
        await import("@/services/embed-worker-pool");

      // Poll real pool init progress while workers load ONNX models.
      // Replaces the old time-based fake progress with worker-reported progress.
      const poolProgressInterval = setInterval(() => {
        if (!isCurrentEmbeddingRun(runId)) {
          return;
        }
        const pct = getPoolInitProgress();
        if (pct > 0) {
          setCurrentProgress({
            ...currentProgress,
            downloadPercent: pct,
            loadingStartedAt: null, // real progress, no need for time estimate
          });
          if (isEmbedding) {
            onProgress?.(currentProgress);
          }
        }
      }, 300);

      try {
        await initWorkerPool(modelPath, attemptUseGPU, shouldStopRun);
      } finally {
        clearInterval(poolProgressInterval);
        // Mark init complete at 100%
        if (isCurrentEmbeddingRun(runId)) {
          setCurrentProgress({
            ...currentProgress,
            downloadPercent: 100,
            loadingStartedAt: null,
          });
          if (isEmbedding) {
            onProgress?.(currentProgress);
          }
        }
      }
      poolReady = true;

      if (shouldStopRun()) {
        throw new Error("Embedding run stopped before worker pool dispatch");
      }
      let inferred = 0;
      let settled = 0;
      let lastUpdate = Number.NEGATIVE_INFINITY;
      const report = (force = false) => {
        if (!isCurrentEmbeddingRun(runId)) {
          return;
        }
        setCurrentProgress({
          processed,
          total,
          inferred,
          persisted: processed,
          pendingPersistence: Math.max(0, inferred - settled),
          failed: photoFailures.size + persistenceFailures.size,
          phase: "embedding",
          currentFile: "",
          loadingStartedAt: null,
        });
        if (isEmbedding && (force || performance.now() - lastUpdate >= 200)) {
          lastUpdate = performance.now();
          onProgress?.(currentProgress);
        }
      };
      report(true);
      for await (const page of pages()) {
        const before = inferred;
        await embedWithPool(
          page,
          (done) => {
            inferred = before + done;
            report();
          },
          shouldStopRun,
          async (results) => {
            processed += await persistBatch(results);
            settled += results.length;
            report();
          },
          true
        );
      }
      report(true);
      // After pool completes (or stops due to cancel): check for cancellation
      if (
        isCurrentEmbeddingRun(runId) &&
        getAiControlState() === "cancelling"
      ) {
        console.log("[AI] Embedding cancelled by user, cleaning up...");
        await cleanupPartialEmbedding(runId);
        setCurrentProgress({
          processed: 0,
          total: 0,
          phase: "idle",
          currentFile: "",
          downloadPercent: undefined,
        });
        onProgress?.(currentProgress);
        finishRun("idle");
        shutdownPool();
        return 0;
      }

      if (isCurrentEmbeddingRun(runId) && getAiControlState() === "pausing") {
        console.log(
          `[AI] Embedding paused at ${processed}/${total}, preserving state`
        );
        setCurrentProgress({
          processed,
          total,
          phase: "embedding",
          currentFile: `paused at ${processed}/${total}`,
          downloadPercent: undefined,
          loadingStartedAt: null,
        });
        onProgress?.(currentProgress);
        finishRun("paused");
        shutdownPool();
        return processed;
      }
      return null;
    }

    try {
      const stoppedResult = total ? await runPoolEmbedding(useGPU) : null;
      if (stoppedResult !== null) {
        return stoppedResult;
      }
    } catch (poolErr: unknown) {
      diagnosticError = poolErr;
      if (shouldStopRun()) {
        return await settleStoppedRun(processed);
      }
      if (
        isEmbeddingProviderError(poolErr) &&
        useGPU &&
        !gpuFallbackAttempted
      ) {
        gpuFallbackAttempted = true;
        console.warn(
          `[AI] DirectML embedding failed; cleaning partial vectors and retrying the full run on CPU: ${getErrorMessage(poolErr)}`
        );
        appendAiWorkerLog(
          `[Embedding] DirectML failed; CPU fallback started: ${getErrorMessage(poolErr)}`
        );
        await cleanupPartialEmbedding(runId);
        writer = new EmbeddingWriter(
          runTable,
          (await withVectorDbOperation(() => runTable.countRows())) === 0
        );
        processed = 0;

        versions.clear();
        animations.clear();
        photoFailures.clear();
        persistenceFailures.clear();
        superseded = false;
        poolReady = false;
        shutdownPool();
        try {
          const stoppedResult = await runPoolEmbedding(false);
          if (stoppedResult !== null) {
            return stoppedResult;
          }
        } catch (cpuErr: unknown) {
          diagnosticError = cpuErr;
          console.error(
            `[AI] CPU retry after DirectML failure also failed: ${getErrorMessage(cpuErr)}`
          );
          appendAiWorkerLog(
            `[Embedding] CPU fallback failed after DirectML failure: ${getErrorMessage(cpuErr)}`
          );
          throw cpuErr;
        }
      } else {
        console.error("[AI] Worker pool failed:", getErrorMessage(poolErr));
        if (poolReady || poolErr instanceof EmbeddingWorkerError) {
          shutdownPool();
          throw poolErr;
        }
      }
    }

    // If pool was cancelled or paused, don't proceed to fallback
    if (shouldStopRun()) {
      return await settleStoppedRun(processed);
    }

    // If pool is not available, fall back to legacy per-batch fork
    if (total && !poolReady) {
      const legacyTable = photoTable;
      if (!legacyTable) {
        return await settleStoppedRun(processed);
      }

      const recoverBatch = createEmbeddingBatchRecovery(
        shouldStopRun,
        () => false,
        (attempt, error) =>
          appendAiWorkerLog(
            `[Batch Worker] retry attempt=${attempt}: ${getErrorMessage(error)}`
          )
      );
      for await (const unprocessed of pages()) {
        for (let i = 0; i < unprocessed.length; i += BATCH_SIZE) {
          if (shouldStopRun()) {
            console.log("[AI] Embedding stopped by user");
            break;
          }
          const batch = unprocessed.slice(i, i + BATCH_SIZE);
          setCurrentProgress({
            processed,
            total,
            phase: "embedding",
            currentFile: `batch ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(total / BATCH_SIZE)}`,
            downloadPercent: undefined,
            loadingStartedAt: null,
          });
          onProgress?.(currentProgress);
          const results = await recoverBatch(batch, (photos) =>
            runEmbedBatch(photos, modelPath, shouldStopRun)
          );
          if (shouldStopRun()) {
            break;
          }
          const batchCount = await persistBatch(results);
          processed += batchCount;
          if (batchCount < batch.length) {
            console.warn(`[AI] Batch: ${batchCount}/${batch.length} succeeded`);
          }
        }
      }
    }
    // If paused, skip the final phase reporting — already set in pool section
    if (shouldStopRun()) {
      return await settleStoppedRun(processed);
    }

    if (!isCurrentEmbeddingRun(runId)) {
      return processed;
    }

    let finalProgress: EmbedProgress;
    if (total === 0 && totalPhotos === 0) {
      finalProgress = {
        processed: 0,
        total: 0,
        phase: "idle",
        currentFile: "",
        downloadPercent: undefined,
      };
    } else if (total === 0 && totalPhotos > 0) {
      finalProgress = {
        processed: processedCount,
        total: processedCount,
        phase: "complete",
        currentFile: "",
        downloadPercent: undefined,
      };
    } else if (processed === 0) {
      finalProgress = {
        processed: 0,
        total,
        phase: "error",
        currentFile: "",
        downloadPercent: undefined,
        error:
          "AI 嵌入失败：Worker 进程未能处理任何照片，请检查模型文件和依赖是否完整",
      };
    } else {
      finalProgress = {
        processed,
        total,
        phase: "complete",
        currentFile: "",
        downloadPercent: undefined,
      };
    }

    const tagStarted = performance.now();
    const autoTagIds =
      finalProgress.phase === "error" ? [] : drainPendingAutoTagPhotoIds();
    let tagError: string | undefined;
    if (finalProgress.phase !== "error" && autoTagIds.length > 0) {
      diagnosticStage = "tagging";
      setCurrentProgress({
        processed: 0,
        total: autoTagIds.length,
        phase: "tagging",
        currentFile: "",
        downloadPercent: undefined,
      });
      onProgress?.(currentProgress);
      try {
        const refreshIds = autoTagIds.filter((id) => animations.has(id));
        const refreshSet = new Set(refreshIds);
        const r = await batchSuggestTags(
          autoTagIds.filter((id) => !refreshSet.has(id)),
          (taggedCount, tagTotal, photoId) => {
            setCurrentProgress({
              processed: taggedCount,
              total: tagTotal,
              phase: "tagging",
              currentFile: String(photoId),
              downloadPercent: undefined,
            });
            onProgress?.(currentProgress);
          }
        );
        if (refreshIds.length && !shouldStopRun()) {
          await batchSuggestTags(refreshIds, undefined, "refresh");
        }
        console.log(
          `[AI] Auto-tag complete: ${r.tagged} tagged, ${r.skipped} skipped (${Math.round(performance.now() - tagStarted)}ms)`
        );
      } catch (err: unknown) {
        if (shouldStopRun()) {
          return await settleStoppedRun(processed);
        }
        addPendingAutoTagPhotoIds(autoTagIds);
        diagnosticError = err;
        tagError = getErrorMessage(err);
        console.error("[AI] Auto-tag failed:", tagError);
      }
    }

    if (shouldStopRun()) {
      if (getAiControlState() === "pausing") {
        addPendingAutoTagPhotoIds(autoTagIds);
      }
      return await settleStoppedRun(processed);
    }

    // Publish the model identity only after every photo in this indexing run
    // has been persisted. A partial, cancelled, or failed build must not make
    // a mixed vector table look complete.
    if (processed === total && photoTable && sameTable()) {
      diagnosticStage = "vector-index";
      const indexReady = await ensureVectorIndex();
      if (
        sameTable() &&
        !shouldStopRun() &&
        ((!total && indexReady) ||
          shouldPublishVectorFingerprint({
            hasVectorTable: Boolean(photoTable),
            indexReady,
            processed,
            runWritable: isRunWritable(runId),
            total,
          }))
      ) {
        await persistActiveVectorFingerprint("fresh-build");
      }
    }

    if (shouldStopRun() || db !== getDatabase()) {
      return await settleStoppedRun(processed);
    }
    const confirmedFailures: PhotoPage = [];
    for (const row of versions.values()) {
      const errorCode = photoFailures.get(row.id)?.errorCode;
      if (
        persistenceFailures.has(row.id) ||
        errorCode === "IMAGE_DECODE_FAILED" ||
        errorCode === "IMAGE_INFERENCE_FAILED"
      ) {
        if (await photoWorkFileUnchanged(row)) {
          confirmedFailures.push(row);
        } else {
          superseded = true;
          photoFailures.delete(row.id);
          options?.onSourceChanged?.(row.id, row.fileRevision);
        }
      }
    }
    if (shouldStopRun() || db !== getDatabase()) {
      return await settleStoppedRun(processed);
    }
    const retry = recordEmbeddingFailures(
      db,
      confirmedFailures.filter(({ id }) => !failureExclusions.has(id)),
      Date.now()
    );
    if (!total || processed || superseded || confirmedFailures.length) {
      options?.onCompleted?.(retry.retryAt);
    }
    // Report only failures that still apply after checking the source files.
    const failureSummary = summarizeEmbeddingFailures(photoFailures.values());
    if (failureSummary.failed > 0) {
      finalProgress.failureSummary = failureSummary;
      const message = `AI indexing: ${failureSummary.failed}/${total} failed; image decoding: ${failureSummary.decodeFailed}, model: ${failureSummary.modelFailed}, inference: ${failureSummary.inferenceFailed}`;
      finalProgress.error = message;
      if (processed === 0) {
        diagnosticError = new Error(message);
      }
    }
    if (
      superseded &&
      processed === 0 &&
      photoFailures.size === 0 &&
      persistenceFailures.size === 0
    ) {
      finalProgress.phase = "idle";
      finalProgress.error = undefined;
    }
    if (retry.newlyExhausted) {
      const { notifyLibraryChange } = await import("../library-change");
      if (db === getDatabase()) {
        notifyLibraryChange(null, "status");
      }
      if (shouldStopRun()) {
        return await settleStoppedRun(processed);
      }
    }

    finalProgress.persisted = finalProgress.processed;
    finalProgress.pendingPersistence = 0;
    finalProgress.failed = photoFailures.size + persistenceFailures.size;
    if (persistenceFailures.size) {
      finalProgress.phase = "error";
      finalProgress.error = `Vector persistence failed (${persistenceFailures.size})`;
    }
    if (tagError) {
      setCurrentProgress({
        processed: currentProgress.processed,
        total: currentProgress.total,
        phase: "tag-error",
        currentFile: "",
        downloadPercent: undefined,
        error: tagError,
      });
    } else {
      setCurrentProgress(finalProgress);
    }
    onProgress?.(currentProgress);

    finishRun("idle");
    return processed;
  } catch (err: unknown) {
    if (!isCurrentEmbeddingRun(runId)) {
      return 0;
    }
    if (shouldStopRun()) {
      return await settleStoppedRun(0);
    }
    const message = getErrorMessage(err);
    diagnosticError = err;
    diagnosticProgress = currentProgress;
    setCurrentProgress({
      processed: currentProgress.processed,
      total: currentProgress.total,
      phase: "error",
      currentFile: "",
      downloadPercent: undefined,
      error: message,
      errorCode: err instanceof EmbeddingWorkerError ? err.code : undefined,
    });
    onProgress?.(currentProgress);
    finishRun("idle");
    throw err;
  } finally {
    finishIndexMetrics();
    if (activeFailureExclusions === failureExclusions) {
      activeFailureExclusions = undefined;
    }
    if (
      didFinishCurrentRun &&
      (currentProgress.phase === "error" ||
        currentProgress.phase === "tag-error")
    ) {
      const progress = diagnosticProgress ?? currentProgress;
      recordAiFailure(diagnosticError ?? currentProgress.error, {
        stage:
          currentProgress.phase === "tag-error" ? "tagging" : diagnosticStage,
        phase: progress.phase,
        processed: progress.processed,
        total: progress.total,
        gpuRequested,
        cpuFallbackAttempted: gpuFallbackAttempted,
      });
    }
    if (isCurrentEmbeddingRun(runId)) {
      setIsEmbedding(false);
    }
    if (didFinishCurrentRun) {
      try {
        // Clear the server cache before notifying renderers to refetch it.
        // Failed/cancelled runs may also have changed persisted AI counts.
        const { invalidateStatsCache } = await import(
          "@/ipc/photos/handlers/stats"
        );
        invalidateStatsCache();
        const { BrowserWindow } = await import("electron");
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.send("ai-embedding-done", {
            error:
              currentProgress.phase === "error"
                ? currentProgress.error
                : undefined,
          });
        }
      } catch {
        /* best-effort */
      }
    }
  }
}
