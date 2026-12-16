import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import type {
  Connection as LanceConnection,
  Table as LanceTable,
} from "@lancedb/lancedb";
import {
  Field,
  FixedSizeList,
  Float32,
  Float64,
  Int32,
  Schema,
} from "apache-arrow";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDatabase } from "@/db";
import { appSettings, photos } from "@/db/schema";
import { invalidateVectorSearch } from "@/services/search-revision";
import { getDataPath } from "@/utils/data-path";
import { libraryIdleFor } from "../library-foreground";
import { MIN_VECTORS_FOR_INDEX } from "./constants";
import { resetEmbeddingRefreshRetry } from "./embedding-refresh-retries";
import { sampleIndexMetrics } from "./index-metrics";
import { getActiveEmbeddingAdapter } from "./model-adapter";
import {
  getActiveEmbeddingModel,
  getActiveEmbeddingRuntimeInfo,
} from "./model-config";
import {
  decideVectorCompatibility,
  getModelFingerprint,
  inspectStoredVectorFingerprint,
  isVectorCompatibilitySearchable,
  SIGLIP_LEGACY_FINGERPRINT,
  type VectorCompatibility,
  verifyAdapterArtifacts,
  writeStoredVectorFingerprint,
} from "./model-fingerprint";
import { currentLanceRows, lancePhotoRevisionFilter } from "./photo-version";
import { drainVectorRemovals } from "./removal-journal";
import {
  _localModelPath,
  colorTable,
  getActiveEmbeddingRuntime,
  isAiIndexResetting,
  isEmbedding,
  isVectorDBReady,
  photoTable,
  setActiveEmbeddingRuntime,
  setColorTable,
  setIsVectorDBReady,
  setPhotoTable,
  setVectorBuildState,
  setVectorCompatibility,
  setVectordb,
  vectordb,
} from "./state";
import { getActiveThresholdProfile } from "./threshold-profile";
import { maintainTable, noteVectorChanges } from "./vector-maintenance";
import {
  getUnreconciledVectorIds,
  planVectorReconciliation,
} from "./vector-reconciliation";

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = error.code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

async function renameLockedVectorDirectory(
  source: string,
  destination: string
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.promises.rename(source, destination);
      return;
    } catch (error) {
      const code = getErrorCode(error);
      if (attempt >= 3 || (code !== "EPERM" && code !== "EBUSY")) {
        throw error;
      }
      // Closed native handles can take a moment to stop blocking a Windows rename.
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
}

function getListSize(type: unknown): number | undefined {
  if (
    typeof type === "object" &&
    type !== null &&
    "listSize" in type &&
    typeof type.listSize === "number"
  ) {
    return type.listSize;
  }
  return undefined;
}

interface ArrayLikeVector {
  toArray: () => ArrayLike<number>;
}

function isArrayLikeVector(value: unknown): value is ArrayLikeVector {
  return (
    typeof value === "object" &&
    value !== null &&
    "toArray" in value &&
    typeof value.toArray === "function"
  );
}

function isNumberIterable(value: unknown): value is Iterable<number> {
  return (
    typeof value === "object" && value !== null && Symbol.iterator in value
  );
}

// ── 向量数据库定期维护 ──────────────────────────────────────────────
// 数据追加后 LanceDB 产生碎片和旧版本文件，定期压缩清理释放磁盘空间。
let maintenanceTimer: ReturnType<typeof setInterval> | null = null;
let maintenanceRunning = false;

async function runVectorMaintenance() {
  if (
    maintenanceRunning ||
    !isVectorDBReady ||
    pendingOperations ||
    !libraryIdleFor(60_000) ||
    isEmbedding
  ) {
    return;
  }
  maintenanceRunning = true;
  const generation = vectorDbGeneration;
  try {
    const { isImportQueueBusy } = await import("../import-queue");
    const { isIndexing } = await import("../indexer");
    const idle = () =>
      generation === vectorDbGeneration &&
      !barriers &&
      isVectorDBReady &&
      !isAiIndexResetting &&
      !isEmbedding &&
      !isImportQueueBusy() &&
      !isIndexing() &&
      libraryIdleFor(60_000);
    for (const [table, name, dimensions] of [
      [
        photoTable,
        "photo_embeddings",
        getActiveEmbeddingModel().vectorDimensions,
      ],
      [colorTable, "color_embeddings", 3],
    ] as const) {
      if (!idle() || pendingOperations) {
        return;
      }
      if (table) {
        await withVectorDbOperation(
          () =>
            maintainTable(
              table,
              name,
              dimensions,
              path.join(getDataPath(), "vectors"),
              () => idle() && pendingOperations === 1
            ),
          { kind: "maintenance", count: 0 }
        );
      }
    }
  } catch (error) {
    console.warn("[AI] Maintenance unavailable", getErrorCode(error));
  } finally {
    maintenanceRunning = false;
  }
}

function scheduleVectorMaintenance() {
  if (maintenanceTimer) {
    return;
  }
  maintenanceTimer = vectorOperationContext.exit(() =>
    setInterval(runVectorMaintenance, 60_000)
  );
  maintenanceTimer.unref?.();
}

function clearVectorMaintenance(): void {
  if (maintenanceTimer) {
    clearInterval(maintenanceTimer);
    maintenanceTimer = null;
  }
}

let vectorDbInitPromise: Promise<void> | null = null;
let vectorDbGeneration = 0;
let vectorDbOperationTail = Promise.resolve();
const vectorOperationContext = new AsyncLocalStorage<{ active: boolean }>();
let pendingOperations = 0;
let barriers = 0;
let stalled = false;
const MAX_PENDING_OPERATIONS = 32;

function lifecycleBarrier<T>(operation: () => Promise<T>): Promise<T> {
  barriers++;
  return withVectorDbOperation(operation, {
    kind: "lifecycle",
    count: 0,
  }).finally(() => {
    barriers--;
  });
}
const SLOW_VECTOR_OPERATION_MS = 10_000;

interface VectorOperationInfo {
  count: number;
  kind: "color" | "embedding" | "lifecycle" | "maintenance" | "search";
}

/** Serialize initialization, rebuild/close, embedding and search IO. */
export function withVectorDbOperation<T>(
  operation: () => Promise<T> | T,
  info?: VectorOperationInfo
): Promise<T> {
  if (vectorOperationContext.getStore()?.active) {
    return Promise.resolve().then(operation);
  }
  if (
    info?.kind !== "lifecycle" &&
    (pendingOperations >= MAX_PENDING_OPERATIONS ||
      ((barriers || stalled) && info))
  ) {
    return Promise.reject(new Error("Vector database busy"));
  }
  const queuedAt = performance.now();
  const ahead = pendingOperations++;
  let startedAt: number | undefined;
  const timing = () => {
    const now = performance.now();
    return {
      kind: info?.kind ?? "other",
      count: info?.count,
      ahead,
      generation: vectorDbGeneration,
      // Exactly one operation owns the serialized queue while it's running.
      waiting: pendingOperations - 1,
      queueMs: Math.round((startedAt ?? now) - queuedAt),
      executionMs: startedAt === undefined ? 0 : Math.round(now - startedAt),
    };
  };
  const slow = setTimeout(() => {
    console.warn("[AI] Slow vector operation", {
      ...timing(),
      phase: startedAt === undefined ? "queued" : "running",
    });
  }, SLOW_VECTOR_OPERATION_MS);
  slow.unref?.();
  const execute = () => {
    startedAt = performance.now();
    const blocked = setTimeout(() => {
      stalled = true;
      console.warn("[AI] Vector database busy", {
        ...timing(),
        phase: "running",
      });
    }, 30_000);
    blocked.unref?.();
    const lease = { active: true };
    return vectorOperationContext.run(lease, async () => {
      try {
        const value = await operation();
        if (info?.kind === "color" && colorTable) {
          noteVectorChanges(colorTable, info.count);
        }
        if (info?.kind === "embedding" && photoTable) {
          noteVectorChanges(photoTable, info.count);
        }
        return value;
      } finally {
        lease.active = false;
        clearTimeout(slow);
        clearTimeout(blocked);
        stalled = false;
        const stats = timing();
        sampleIndexMetrics({
          queueMs: stats.queueMs,
          executionMs: stats.executionMs,
        });
        pendingOperations--;
        if (info || performance.now() - queuedAt >= SLOW_VECTOR_OPERATION_MS) {
          console.info("[AI] Vector operation timing", stats);
        }
      }
    });
  };
  const run = vectorDbOperationTail.then(execute, execute);
  vectorDbOperationTail = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

export function getVectorDbGeneration(): number {
  return vectorDbGeneration;
}

/** Use Lance's committed version, not SQLite's stable per-photo vector ID.
 * The operation queue also waits for embedding writes and SQLite bookkeeping.
 * An interrupted write changes the durable version even before bookkeeping.
 */
export function getDuplicateVectorRevision(): Promise<string> {
  return withVectorDbOperation(async () => {
    if (!(isVectorDBReady && photoTable)) {
      return `unavailable:${vectorDbGeneration}`;
    }
    return `${vectorDbGeneration}:${await photoTable.version()}:${getActiveEmbeddingRuntime()?.vectorCompatibility ?? "unknown"}`;
  });
}

function modelRootCandidates(): string[] {
  const candidates = [
    path.join(getDataPath(), "models"),
    path.join(process.cwd(), "models"),
    _localModelPath,
  ];
  return [
    ...new Set(
      candidates.filter((candidate): candidate is string => !!candidate)
    ),
  ];
}

async function canAdoptLegacyVectorStore(): Promise<boolean> {
  const adapter = getActiveEmbeddingAdapter();
  for (const modelRoot of modelRootCandidates()) {
    if (await verifyAdapterArtifacts(modelRoot, adapter.artifacts)) {
      return true;
    }
  }
  return false;
}

async function inspectVectorCompatibility(
  dataPath: string,
  dimensions: number,
  rowCount: number
): Promise<{ status: VectorCompatibility; adoptLegacy: boolean }> {
  const adapter = getActiveEmbeddingAdapter();
  const fingerprint = getModelFingerprint(adapter);
  const marker = inspectStoredVectorFingerprint(dataPath);
  if (marker.state === "valid") {
    setVectorBuildState(marker.value.buildState ?? "ready");
  }
  const shouldVerifyLegacyArtifacts =
    marker.state === "missing" &&
    rowCount > 0 &&
    fingerprint === SIGLIP_LEGACY_FINGERPRINT &&
    adapter.legacyKind === "siglip" &&
    dimensions === adapter.embeddingSpace.dimensions;

  return decideVectorCompatibility({
    active: {
      adapterId: adapter.id,
      dimensions: adapter.embeddingSpace.dimensions,
      fingerprint,
      legacyKind: adapter.legacyKind,
    },
    marker,
    rowCount,
    vectorDimensions: dimensions,
    legacyArtifactsVerified:
      shouldVerifyLegacyArtifacts && (await canAdoptLegacyVectorStore()),
  });
}

function initializeEmbeddingRuntime(): void {
  const info = getActiveEmbeddingRuntimeInfo();
  const profile = getActiveThresholdProfile();
  const current = getActiveEmbeddingRuntime();
  setActiveEmbeddingRuntime({
    ...info,
    vectorCompatibility:
      current?.adapterId === info.adapterId &&
      current.fingerprint === info.fingerprint &&
      current.dimensions === info.dimensions
        ? current.vectorCompatibility
        : "empty",
    thresholdProfileId: profile.profileId,
    calibrationStatus: profile.calibrationStatus,
    vectorBuildState:
      current?.fingerprint === info.fingerprint
        ? current.vectorBuildState
        : undefined,
  });
}

export async function persistActiveVectorFingerprint(
  source: "fresh-build" | "legacy-adoption" = "fresh-build",
  buildState: "building" | "ready" = "ready"
): Promise<void> {
  const adapter = getActiveEmbeddingAdapter();
  await writeStoredVectorFingerprint(getDataPath(), {
    schemaVersion: 1,
    fingerprint: getModelFingerprint(adapter),
    adapterId: adapter.id,
    dimensions: adapter.embeddingSpace.dimensions,
    createdAt: new Date().toISOString(),
    source,
    buildState,
  });
  setVectorBuildState(buildState);
  setVectorCompatibility(
    source === "legacy-adoption" ? "legacy-compatible" : "matching"
  );
}

export function initVectorDB(): Promise<void> {
  // A ready store needs no IO. Keep text encoding independent of queued vector
  // reads/writes; callers acquire their own lease before accessing the tables.
  if (isVectorDBReady && vectordb && photoTable) {
    return Promise.resolve();
  }
  // Readiness polling can arrive while rebuild is deleting the old directory.
  // Recheck after acquiring the same lease as rebuild/close before doing IO.
  return withVectorDbOperation(initVectorDBInOperation);
}

function initVectorDBInOperation(): Promise<void> {
  if (isVectorDBReady && vectordb && photoTable) {
    return Promise.resolve();
  }

  if (!vectorDbInitPromise) {
    const promise = initializeVectorDB().catch(async (error: unknown) => {
      // A transient validation failure must not leak a half-open connection
      // into search, or leave a locked table behind for the next attempt.
      const connection = vectordb;
      const handles = [photoTable, colorTable, connection];
      setIsVectorDBReady(false);
      setPhotoTable(null);
      setColorTable(null);
      setVectordb(null);
      for (const handle of handles) {
        try {
          await handle?.close?.();
        } catch {
          console.warn("[AI] Failed to close incomplete vector connection");
        }
      }
      throw error;
    });
    const trackedPromise = promise.finally(() => {
      if (vectorDbInitPromise === trackedPromise) {
        vectorDbInitPromise = null;
      }
    });
    vectorDbInitPromise = trackedPromise;
  }

  return vectorDbInitPromise;
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Vector DB startup keeps compatibility checks, corruption recovery, and table setup in one flow.
async function initializeVectorDB(): Promise<void> {
  const generation = vectorDbGeneration;
  initializeEmbeddingRuntime();
  // 清理上次重建残留的 .bak 目录
  await cleanupStaleBackups();

  const vectorPath = path.join(getDataPath(), "vectors");

  console.log(`[AI] Initializing vector DB at: ${vectorPath}`);
  const lancedb = await import("@lancedb/lancedb");

  let db: LanceConnection;
  try {
    // A rejected fingerprint keeps the connection available for explicit
    // rebuilding. Readiness polling must not leak a new connection each time.
    db = vectordb ?? (await lancedb.connect(vectorPath));
  } catch (err: unknown) {
    const message = getErrorMessage(err);
    console.error("[AI] LanceDB connect failed:", message);
    throw new Error(`Failed to connect to vector database: ${message}`);
  }
  if (generation !== vectorDbGeneration) {
    try {
      await db.close();
    } catch {
      /* best-effort close for a superseded connection */
    }
    throw new Error("Vector DB initialization superseded");
  }
  setVectordb(db);
  const model = getActiveEmbeddingModel();
  const vectorDimensions = model.vectorDimensions;

  const tableNames = await db.tableNames();

  if (tableNames.includes("photo_embeddings")) {
    const table = await db.openTable("photo_embeddings");
    if (table) {
      setPhotoTable(table);

      const existingRowCount = await table.countRows();
      const compatibility = await inspectVectorCompatibility(
        getDataPath(),
        vectorDimensions,
        existingRowCount
      );
      setVectorCompatibility(compatibility.status);
      if (
        existingRowCount > 0 &&
        !isVectorCompatibilitySearchable(compatibility.status)
      ) {
        throw new Error(
          `Vector store is incompatible with active embedding model (${compatibility.status}); rebuild required`
        );
      }

      // Model changes also change the vector schema and require re-indexing.
      const schema = await table.schema();
      const vectorField = schema.fields.find(
        (field) => field.name === "vector"
      );
      const schemaValid =
        vectorField &&
        vectorField.type !== null &&
        typeof vectorField.type === "object" &&
        getListSize(vectorField.type) === vectorDimensions;

      if (schemaValid) {
        try {
          await ensureContentRevisionColumn(table);
        } catch (error) {
          throw new Error("Could not upgrade vector content revisions", {
            cause: error,
          });
        }
        console.log("[AI] Opened existing photo_embeddings table (schema OK)");

        // Verify readability before recording a successful startup.
        const validation = await validateVectorDB();

        if (validation.healthy) {
          if (compatibility.adoptLegacy) {
            await persistActiveVectorFingerprint("legacy-adoption");
            console.log("[AI] Adopted legacy SigLIP v1 vector fingerprint");
          }
          // Data is intact. If the marker is missing, it was a clean dev
          // restart or similar — just write it now and continue.
          if (!isIndexCleanShutdown()) {
            console.log(
              "[AI] Marker missing but data healthy — writing marker (clean restart)"
            );
            markIndexReady();
          }

          const indexOk = await ensureVectorIndex();
          if (!indexOk) {
            console.warn(
              "[AI] Proceeding without vector index — search may be slower"
            );
          }

          // ── 初始化颜色向量表（如不存在则创建） ───────────────
          await initColorTable(db);

          // 后台回填已有的 dominant_colors 到 LanceDB 颜色表
          startColorBackfill();

          setIsVectorDBReady(true);
          scheduleVectorMaintenance();
          return;
        }

        // An unreadable store can be temporarily locked or offline.
        throw new Error(`Vector validation failed: ${validation.reason}`);
      }
      throw new Error("Vector dimensions do not match the active model");
    }
  }

  // Create a fresh table matching the active embedding model.
  const schema = new Schema([
    new Field("photo_id", new Int32()),
    new Field(
      "vector",
      new FixedSizeList(vectorDimensions, new Field("item", new Float32()))
    ),
    new Field("created_at", new Float64()),
    new Field("content_revision", new Int32()),
  ]);

  const newTable = await db.createEmptyTable("photo_embeddings", schema);
  setPhotoTable(newTable);
  setVectorCompatibility("empty");
  // Record the input protocol before the first write so interrupted builds
  // can resume only with the same image preprocessing and model identity.
  await persistActiveVectorFingerprint("fresh-build", "building");
  console.log(
    `[AI] Created photo_embeddings table (FixedSizeList<Float32>[${vectorDimensions}], ${model.displayName})`
  );
  markIndexDirty(); // New table has no data — will be set to ready after index build completes

  // ── 初始化颜色向量表（3D RGB） ───────────────────────────────────
  await initColorTable(db);

  // 后台回填已有的 dominant_colors 到 LanceDB 颜色表（不阻塞启动）
  startColorBackfill();

  setIsVectorDBReady(true);
  scheduleVectorMaintenance();
}

export function buildPhotoIdFilter(ids: number[]): string {
  const validated = ids.filter(
    (id) => Number.isInteger(id) && id > 0 && id < 2_147_483_647
  );
  if (validated.length === 0) {
    throw new Error("[AI] buildPhotoIdFilter: no valid IDs");
  }
  if (validated.length >= 32) {
    const uniqueIds = new Set(validated);
    let minimum = Number.POSITIVE_INFINITY;
    let maximum = Number.NEGATIVE_INFINITY;
    for (const id of uniqueIds) {
      minimum = Math.min(minimum, id);
      maximum = Math.max(maximum, id);
    }
    // On the Int32 photo_id column, a complete integer interval is exactly IN.
    if (uniqueIds.size >= 32 && uniqueIds.size === maximum - minimum + 1) {
      return `photo_id BETWEEN ${minimum} AND ${maximum}`;
    }
  }
  return `photo_id IN (${validated.join(", ")})`;
}

/**
 * 清理孤儿和重复向量。
 * - SQLite 中不存在或已软删除的 photo_id：直接删除
 * - 同一有效 photo_id 存在多条向量：删除全部旧向量，并把照片重新排队嵌入
 */
export function cleanupOrphanVectors(ids: number[]): Promise<number> {
  const generation = vectorDbGeneration;
  return withVectorDbOperation(() =>
    generation === vectorDbGeneration ? cleanupOrphans(ids) : 0
  );
}

async function cleanupOrphans(softDeletedIds: number[]): Promise<number> {
  if (!(isVectorDBReady && photoTable)) {
    return 0;
  }
  let deleted = 0;
  try {
    const allRows = (await photoTable
      .query()
      .select(["photo_id"])
      .toArray()) as Array<{ photo_id: number }>;
    const db = getDatabase();
    const validIds = new Set(
      db
        .select({ id: photos.id })
        .from(photos)
        .where(isNull(photos.deletedAt))
        .all()
        .map((row) => row.id)
    );
    const { duplicateIds, orphanIds } = planVectorReconciliation(
      allRows.map((row) => row.photo_id),
      validIds,
      softDeletedIds
    );
    const idsToDelete = [...new Set([...orphanIds, ...duplicateIds])];
    const CHUNK_SIZE = 500;

    for (let index = 0; index < idsToDelete.length; index += CHUNK_SIZE) {
      invalidateVectorSearch();
      await photoTable.delete(
        buildPhotoIdFilter(idsToDelete.slice(index, index + CHUNK_SIZE))
      );
    }

    if (duplicateIds.length > 0) {
      for (let index = 0; index < duplicateIds.length; index += CHUNK_SIZE) {
        db.update(photos)
          .set({ isAiProcessed: false })
          .where(
            inArray(photos.id, duplicateIds.slice(index, index + CHUNK_SIZE))
          )
          .run();
      }
    }

    if (idsToDelete.length > 0) {
      const remainingRows = (await photoTable
        .query()
        .select(["photo_id"])
        .toArray()) as Array<{ photo_id: number }>;
      const failedIds = getUnreconciledVectorIds(
        idsToDelete,
        remainingRows.map((row) => Number(row.photo_id))
      );
      if (failedIds.length > 0) {
        throw new Error(
          `Vector reconciliation could not remove photo IDs: ${failedIds.join(",")}`
        );
      }
      deleted = Math.max(0, allRows.length - remainingRows.length);
      console.log(
        `[AI] Vector reconciliation: removed ${deleted} rows (${orphanIds.length} orphan photo IDs, ${duplicateIds.length} duplicate photo IDs re-queued)`
      );
    }
  } catch (err: unknown) {
    console.error("[AI] Orphan vector cleanup failed:", getErrorMessage(err));
    throw err;
  }
  return deleted;
}

export async function deletePhotoVectors(photoIds: number[]): Promise<void> {
  const generation = vectorDbGeneration;
  if (photoIds.length === 0) {
    return;
  }
  if (!(isVectorDBReady && photoTable)) {
    await initVectorDB();
  }
  return withVectorDbOperation(() => {
    if (generation !== vectorDbGeneration) {
      return;
    }
    return deletePhotoVectorsInOperation(photoIds);
  });
}

async function deletePhotoVectorsInOperation(
  photoIds: number[]
): Promise<void> {
  if (photoIds.length === 0) {
    return;
  }

  try {
    if (!(isVectorDBReady && photoTable)) {
      await initVectorDB();
    }
    if (!photoTable) {
      throw new Error("vector database is not available");
    }

    const start = performance.now();
    const uniqueIds = [...new Set(photoIds)];
    const CHUNK_SIZE = 500;
    for (let index = 0; index < uniqueIds.length; index += CHUNK_SIZE) {
      invalidateVectorSearch();
      await photoTable.delete(
        buildPhotoIdFilter(uniqueIds.slice(index, index + CHUNK_SIZE))
      );
    }
    sampleIndexMetrics({ deleteMs: performance.now() - start });
    console.log(
      `[AI] Deleted vectors for ${uniqueIds.length} photos from LanceDB`
    );
  } catch (err: unknown) {
    console.error("[AI] Failed to delete vectors:", getErrorMessage(err));
    throw err;
  }
}

export function getPhotoVectors(
  photoIds: number[],
  strict = false
): Promise<Map<number, number[]>> {
  return withVectorDbOperation(() =>
    getPhotoVectorsInOperation(photoIds, strict)
  );
}

async function getPhotoVectorsInOperation(
  photoIds: number[],
  strict = false
): Promise<Map<number, number[]>> {
  const map = new Map<number, number[]>();
  if (!(isVectorDBReady && photoTable) || photoIds.length === 0) {
    return map;
  }
  try {
    const filter = lancePhotoRevisionFilter("embedding", photoIds);
    const rows = (await photoTable.query().where(filter).toArray()) as Record<
      string,
      unknown
    >[];
    for (const row of currentLanceRows(rows, "embedding")) {
      const pid = row.photo_id as number;
      const rawVec = row.vector;
      if (pid == null || !rawVec) {
        continue;
      }

      // LanceDB returns Apache Arrow Vector — normalize to number[]
      let vec: number[];
      if (Array.isArray(rawVec)) {
        vec = rawVec as number[];
      } else if (isArrayLikeVector(rawVec)) {
        vec = Array.from(rawVec.toArray());
      } else if (ArrayBuffer.isView(rawVec)) {
        vec = Array.from(rawVec as Float32Array);
      } else if (isNumberIterable(rawVec)) {
        vec = Array.from(rawVec);
      } else {
        continue;
      }

      if (vec.length > 0) {
        map.set(pid, vec);
      }
    }
  } catch (err: unknown) {
    console.error("[AI] getPhotoVectors failed:", getErrorMessage(err));
    if (strict) {
      throw err;
    }
  }
  return map;
}

export function ensureVectorIndex(force = false): Promise<boolean> {
  return withVectorDbOperation(() => ensureVectorIndexInOperation(force));
}

async function ensureVectorIndexInOperation(force: boolean): Promise<boolean> {
  if (!photoTable) {
    return false;
  }

  try {
    const indices = await photoTable.listIndices();
    const hasIndex = indices.find(
      (idx) => idx.columns.includes("vector") || idx.name === "vector_idx"
    );

    if (hasIndex && !force) {
      const stats = await photoTable.indexStats?.(hasIndex.name);
      if (stats) {
        console.info("[AI] Incremental index", stats);
      }
      return true;
    }

    const rowCount = await photoTable.countRows();
    if (rowCount < MIN_VECTORS_FOR_INDEX) {
      console.log(
        `[AI] Index not needed: ${rowCount} < ${MIN_VECTORS_FOR_INDEX} threshold`
      );
      return true;
    }

    const { Index: LIdx } = await import("@lancedb/lancedb");
    console.log(
      `[AI] ${force ? "Rebuilding" : "Creating"} vector index on ${rowCount} rows...`
    );
    // Crash-safety: mark dirty before the potentially-long index build,
    // so unclean shutdown during ANY index creation is detected on next startup.
    markIndexDirty();
    await photoTable.createIndex("vector", {
      config: LIdx.ivfPq({
        numPartitions: Math.max(2, Math.floor(Math.sqrt(rowCount))),
        distanceType: "cosine",
      }),
    });
    console.log("[AI] Vector index ready");
    markIndexReady();
    return true;
  } catch (err: unknown) {
    console.error("[AI] Index creation failed:", getErrorMessage(err));
    return false;
  }
}

export function isVectorDBInitialized(): boolean {
  return isVectorDBReady && vectordb !== null && photoTable !== null;
}

/**
 * 对已初始化的向量数据库进行快速健康检查。
 * 在不触发重量操作的前提下验证底层数据文件可读性。
 * 返回 { healthy: true } 表示通过；{ healthy: false, reason } 表示需要自动修复。
 */
export async function validateVectorDB(): Promise<{
  healthy: boolean;
  reason?: string;
}> {
  // 直接检查 photoTable 实例是否存在（不依赖 isVectorDBReady，
  // 因为本函数可能在 initVectorDB 还未标记 ready 时被调用）。
  if (!photoTable) {
    return { healthy: false, reason: "vector DB not initialized" };
  }

  // Phase 1: countRows — 验证数据文件可读
  let rowCount = 0;
  try {
    rowCount = await photoTable.countRows();
  } catch (err: unknown) {
    return {
      healthy: false,
      reason: `countRows failed: ${getErrorMessage(err)}`,
    };
  }

  // Phase 2: query 1 row — 验证向量列结构可序列化
  if (rowCount > 0) {
    try {
      await photoTable.query().limit(1).toArray();
    } catch (err: unknown) {
      return {
        healthy: false,
        reason: `query failed: ${getErrorMessage(err)}`,
      };
    }
  }

  // Phase 3: listIndices — 验证索引元数据可读
  try {
    await photoTable.listIndices();
  } catch (err: unknown) {
    return {
      healthy: false,
      reason: `listIndices failed: ${getErrorMessage(err)}`,
    };
  }

  return { healthy: true };
}

/**
 * 将所有照片的 isAiProcessed 标志重置为 false。
 * 在向量数据库重建后调用，使系统重新索引导入所有图片。
 */
export function resetAllAiProcessedFlags(): number {
  try {
    const db = getDatabase();
    const result = db
      .update(photos)
      .set({ isAiProcessed: false, ...resetEmbeddingRefreshRetry })
      .where(sql`${photos.deletedAt} IS NULL`)
      .run();
    console.log(
      `[AI] Reset isAiProcessed flags: ${result.changes} photos marked for re-index`
    );
    return result.changes;
  } catch (err: unknown) {
    console.error(
      "[AI] Failed to reset isAiProcessed flags:",
      getErrorMessage(err)
    );
    return 0;
  }
}

/**
 * 重建整个向量数据库：关闭连接 → 删除磁盘文件 → 重新初始化空表。
 * 用于修复 LanceDB 索引损坏导致的搜索闪退问题。
 * 调用方需要额外重置 isAiProcessed 标志并重新触发索引。
 *
 * 注意：Windows 上 LanceDB 可能持有 mmap 文件句柄，close() 后不会立即释放。
 * 优先使用 LanceDB 的 dropTable API 清理，失败时用 rename 绕过文件锁。
 */
export function rebuildVectorDB(): Promise<{
  success: boolean;
  error?: string;
}> {
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Rebuild keeps filesystem and LanceDB recovery ordering atomic.
  return lifecycleBarrier(async () => {
    vectorDbGeneration++;
    vectorDbInitPromise = null;
    setIsVectorDBReady(false);
    photoTable?.close?.();
    colorTable?.close?.();
    setPhotoTable(null);
    setColorTable(null);
    try {
      // 1. 优先通过 LanceDB API 清理（正确处理内部文件锁）
      if (vectordb) {
        const tableNames = await vectordb.tableNames();
        if (tableNames.includes("photo_embeddings")) {
          try {
            await vectordb.dropTable("photo_embeddings");
            console.log("[AI] rebuildVectorDB: dropped via LanceDB API");
          } catch (dropErr: unknown) {
            console.warn(
              "[AI] rebuildVectorDB: dropTable failed, will use filesystem fallback:",
              getErrorMessage(dropErr)
            );
          }
        }
      }

      // 2. 关闭连接（先清理维护定时器，避免在已关闭连接上执行维护操作）
      clearVectorMaintenance();
      if (vectordb) {
        try {
          await vectordb.close();
        } catch (err: unknown) {
          console.warn(
            "[AI] rebuildVectorDB: close failed:",
            getErrorMessage(err)
          );
        }
        setVectordb(null);
        setPhotoTable(null);
        setIsVectorDBReady(false);
      }

      // 3. 清理残留文件（处理 dropTable 失败或 close 未释放句柄的情况）
      const vectorPath = path.join(getDataPath(), "vectors");
      if (fs.existsSync(vectorPath)) {
        try {
          await fs.promises.rm(vectorPath, {
            recursive: true,
            force: true,
            maxRetries: 3,
            retryDelay: 100,
          });
          console.log(`[AI] rebuildVectorDB: removed ${vectorPath}`);
        } catch (rmErr: unknown) {
          // Windows mmap 锁：重命名绕过，下次启动时清理
          const code = getErrorCode(rmErr);
          if (code === "EPERM" || code === "EBUSY" || code === "ENOTEMPTY") {
            const bakPath = path.join(
              getDataPath(),
              `vectors.bak.${Date.now()}`
            );
            await renameLockedVectorDirectory(vectorPath, bakPath);
            console.log(
              `[AI] rebuildVectorDB: renamed to ${bakPath} (mmap lock bypass)`
            );
            // 异步清理备份（延迟 10s 等系统释放句柄）
            const cleanupTimer = setTimeout(() => {
              fs.promises
                .rm(bakPath, { recursive: true, force: true, maxRetries: 3 })
                .catch(() => {
                  // Best effort: startup will retry any locked backup.
                });
            }, 10_000);
            cleanupTimer.unref();
          } else {
            throw rmErr;
          }
        }
      }

      // 4. 重新初始化
      await initVectorDB();

      return { success: true };
    } catch (err: unknown) {
      const message = getErrorMessage(err);
      console.error("[AI] rebuildVectorDB failed:", message);
      return { success: false, error: message };
    }
  });
}

/**
 * 清理上一次重建遗留的 .bak 目录（在 initVectorDB 之前调用）。
 * 这些目录是 rebuildVectorDB 在 Windows 上因 mmap 锁无法删除时残留的。
 */
export async function cleanupStaleBackups(): Promise<void> {
  const dataPath = getDataPath();
  try {
    const entries = await fs.promises.readdir(dataPath);
    for (const entry of entries) {
      if (entry.startsWith("vectors.bak.")) {
        const fullPath = path.join(dataPath, entry);
        try {
          await fs.promises.rm(fullPath, { recursive: true, force: true });
          console.log(`[AI] Cleaned up stale backup: ${entry}`);
        } catch {
          // best-effort, will try again next startup
        }
      }
    }
  } catch {
    // best-effort
  }
}

export function closeVectorDB(): Promise<void> {
  return lifecycleBarrier(async () => {
    vectorDbGeneration++;
    vectorDbInitPromise = null;
    clearVectorMaintenance();
    const currentDb = vectordb;
    photoTable?.close?.();
    colorTable?.close?.();
    setVectordb(null);
    setPhotoTable(null);
    setColorTable(null);
    setIsVectorDBReady(false);
    if (currentDb) {
      try {
        diagLog("closeVectorDB: calling vectordb.close()");
        await currentDb.close();
        diagLog("closeVectorDB: OK");
        markIndexReady();
      } catch (err: unknown) {
        diagLog(`closeVectorDB: ERROR ${getErrorMessage(err)}`);
      }
    } else {
      diagLog("closeVectorDB: vectordb already null, skip");
    }
  });
}

// ── Crash-safety marker ─────────────────────────────────────────────────
// Writes a .index_ready marker after clean shutdown / index completion.
// If the marker is missing on startup, the previous session did not exit
// cleanly. The next startup verifies the table before accepting writes.

function indexReadyPath(): string {
  return path.join(getDataPath(), "vectors", ".index_ready");
}

function markIndexReady(): void {
  try {
    const markerPath = indexReadyPath();
    const dir = path.dirname(markerPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(markerPath, Date.now().toString(), "utf-8");
  } catch {
    // best-effort
  }
}

function markIndexDirty(): void {
  try {
    const markerPath = indexReadyPath();
    if (fs.existsSync(markerPath)) {
      fs.unlinkSync(markerPath);
    }
  } catch {
    // best-effort
  }
}

function isIndexCleanShutdown(): boolean {
  try {
    return fs.existsSync(indexReadyPath());
  } catch {
    return false;
  }
}

// ── 颜色向量表（Color Vector Table） ──────────────────────────────
// 替代 SQLite closest_color_dist JS UDF 全表扫描，将主导色 [R,G,B] 存入
// LanceDB 3D 向量表，利用 IVF_PQ ANN 将 O(N) 转化为 O(log N)。

export async function ensureContentRevisionColumn(
  table: LanceTable
): Promise<void> {
  const schema = await table.schema();
  if (!schema.fields.some((field) => field.name === "content_revision")) {
    await table.addColumns([
      { name: "content_revision", valueSql: "CAST(0 AS INT)" },
    ]);
  }
}

const COLOR_TABLE_NAME = "color_embeddings";
const COLOR_VECTOR_DIM = 3;

async function initColorTable(db: LanceConnection): Promise<void> {
  try {
    const tableNames = await db.tableNames();

    if (tableNames.includes(COLOR_TABLE_NAME)) {
      const table = await db.openTable(COLOR_TABLE_NAME);
      setColorTable(table);
      await ensureContentRevisionColumn(table);
      console.log("[AI] Opened existing color_embeddings table");
      return;
    }

    // 创建新表
    const schema = new Schema([
      new Field("photo_id", new Int32()),
      new Field(
        "vector",
        new FixedSizeList(COLOR_VECTOR_DIM, new Field("item", new Float32()))
      ),
      new Field("content_revision", new Int32()),
    ]);

    const table = await db.createEmptyTable(COLOR_TABLE_NAME, schema);
    setColorTable(table);
    console.log(
      "[AI] Created color_embeddings table (FixedSizeList<Float32>[3])"
    );
  } catch (err: unknown) {
    colorTable?.close?.();
    setColorTable(null);
    console.warn("[AI] Color table init skipped:", getErrorMessage(err));
    // 非关键路径：颜色搜索降级为 SQLite UDF
  }
}

export interface ColorVectorEntry {
  analysisGeneration?: number;
  b: number;
  contentRevision?: number;
  g: number;
  photoId: number;
  r: number;
}

/** Write a color vector only for the metadata snapshot it came from. */
export function upsertColorVector(
  photoId: number,
  r: number,
  g: number,
  b: number,
  contentRevision = 0,
  analysisGeneration?: number
): Promise<void> {
  return upsertColorVectors([
    { photoId, r, g, b, contentRevision, analysisGeneration },
  ]);
}

export function upsertColorVectors(
  entries: ColorVectorEntry[],
  isCurrent: () => boolean = () => true
): Promise<void> {
  const generation = vectorDbGeneration;
  const db = getDatabase();
  return withVectorDbOperation(
    async () => {
      const table = colorTable;
      if (
        !entries.length ||
        generation !== vectorDbGeneration ||
        db !== getDatabase() ||
        !isCurrent()
      ) {
        return;
      }
      if (!table) {
        throw new Error("color vector table is not initialized");
      }
      const match = (entry: ColorVectorEntry) =>
        and(
          eq(photos.id, entry.photoId),
          isNull(photos.deletedAt),
          eq(photos.contentRevision, entry.contentRevision ?? 0),
          entry.analysisGeneration === undefined
            ? undefined
            : eq(photos.analysisGeneration, entry.analysisGeneration),
          eq(photos.metadataRevision, photos.contentRevision)
        );
      const current = entries.filter((entry) =>
        db.select({ id: photos.id }).from(photos).where(match(entry)).get()
      );
      if (!current.length) {
        return;
      }
      try {
        await table.delete(
          buildPhotoIdFilter(current.map((entry) => entry.photoId))
        );
        if (db !== getDatabase() || table !== colorTable || !isCurrent()) {
          return;
        }
        await table.add(
          current.map((entry) => ({
            photo_id: entry.photoId,
            vector: [entry.r, entry.g, entry.b],
            content_revision: entry.contentRevision ?? 0,
          }))
        );
        if (db !== getDatabase() || table !== colorTable) {
          return;
        }
        const cancelled = !isCurrent();
        const stale = db.transaction((tx) =>
          current.filter(
            (entry) =>
              cancelled ||
              tx
                .update(photos)
                .set({ colorRevision: entry.contentRevision ?? 0 })
                .where(match(entry))
                .run().changes !== 1
          )
        );
        if (stale.length) {
          await table.delete(
            stale
              .map(
                (entry) =>
                  "(photo_id = " +
                  entry.photoId +
                  " AND content_revision = " +
                  (entry.contentRevision ?? 0) +
                  ")"
              )
              .join(" OR ")
          );
        }
      } finally {
        invalidateVectorSearch();
      }
    },
    { kind: "color", count: entries.length }
  );
}

/** 颜色向量 ANN 搜索。colorTable 不可用时返回 null，调用方降级 SQLite UDF。 */
export function searchByColorVector(
  r: number,
  g: number,
  b: number,
  limit: number,
  allowedPhotoIds?: number[],
  strict = false
): Promise<Array<{ photoId: number; distanceSquared: number }> | null> {
  return withVectorDbOperation(async () => {
    if (!colorTable) {
      return null;
    }
    try {
      const targetVector = Array.from(
        { length: COLOR_VECTOR_DIM },
        (_, i) => [r, g, b][i]
      );
      if (allowedPhotoIds?.length === 0) {
        return [];
      }
      let query = colorTable
        .vectorSearch(targetVector)
        .distanceType("l2")
        .limit(limit);
      const filter = lancePhotoRevisionFilter("color", allowedPhotoIds);
      if (filter) {
        query = query.where(filter).bypassVectorIndex();
      }
      const rawResults = (await query.toArray()) as Record<string, unknown>[];

      return currentLanceRows(rawResults, "color").map((row) => ({
        photoId: row.photo_id as number,
        // LanceDB L2 exposes squared Euclidean distance, the same unit used by
        // SQLite closest_color_dist.
        distanceSquared: row._distance as number,
      }));
    } catch (err: unknown) {
      console.error("[AI] Color vector search failed:", getErrorMessage(err));
      if (strict) {
        throw err;
      }
      return null;
    }
  });
}

/** 删除指定照片的颜色向量 */
export function deleteColorVectors(photoIds: number[]): Promise<void> {
  const generation = vectorDbGeneration;
  return withVectorDbOperation(() => {
    if (generation !== vectorDbGeneration) {
      return;
    }
    return deleteColorVectorsInOperation(photoIds);
  });
}

async function deleteColorVectorsInOperation(
  photoIds: number[]
): Promise<void> {
  if (!photoIds.length) {
    return;
  }
  if (!colorTable) {
    throw new Error("Color database unavailable");
  }
  try {
    for (let i = 0; i < photoIds.length; i += 500) {
      await colorTable.delete(buildPhotoIdFilter(photoIds.slice(i, i + 500)));
    }
  } catch (err: unknown) {
    console.error("[AI] Delete color vectors failed:", getErrorMessage(err));
    throw err;
  } finally {
    invalidateVectorSearch();
  }
}

// best-effort sync write for native crash diagnostics
function diagLog(msg: string) {
  try {
    const dir = path.join(
      process.env.APPDATA || "/tmp",
      "AI Image Manager",
      "logs"
    );
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "migrate.log"),
      `${new Date().toISOString()} ${msg}\n`,
      { flag: "a" }
    );
  } catch {
    /* best-effort */
  }
}

// ── 颜色向量回填 ─────────────────────────────────────────────────────
function startColorBackfill(): void {
  const db = getDatabase();
  const generation = vectorDbGeneration;
  vectorOperationContext
    .exit(() =>
      drainVectorRemovals(
        db,
        deletePhotoVectors,
        deleteColorVectors,
        () => generation === vectorDbGeneration && !barriers
      )
    )
    .catch(() => console.warn("[AI] Pending removals deferred"));
  // Detached work must acquire its own leases; it must not inherit startup's
  // reentrant lease and keep writing after startup has released the queue.
  vectorOperationContext
    .exit(() => backfillColorVectors())
    .catch((err) =>
      console.warn("[AI] Color backfill failed:", getErrorMessage(err))
    );
}

// 将已有 dominant_colors 但 LanceDB 中无颜色向量的照片批量回填。
// 首次启动时自动运行，后续跳过（通过 app_settings 标记）。
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Backfill coordinates marker checks, JSON normalization, batch writes, and yielding without changing startup lifecycle.
export async function backfillColorVectors(): Promise<{
  total: number;
  backfilled: number;
}> {
  if (!colorTable) {
    console.log("[AI] Color backfill skipped: colorTable not initialized");
    return { total: 0, backfilled: 0 };
  }
  const db = getDatabase();
  const backfillTable = await withVectorDbOperation(async () => {
    const table = colorTable;
    if (!table) {
      console.log("[AI] Color backfill skipped: colorTable not initialized");
      return null;
    }
    const marker = db
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, "color_vectors_backfilled"))
      .get();
    if (marker?.value === "true") {
      if ((await table.countRows()) > 0) {
        console.log("[AI] Color backfill: already completed (marker set)");
        return null;
      }
      // Rebuilding vectors removes the color table while SQLite survives.
      // Clear the stale marker before writing so an interrupted refill retries.
      db.run(
        sql`DELETE FROM app_settings WHERE key = 'color_vectors_backfilled'`
      );
    }
    return table;
  });
  if (!backfillTable) {
    return { total: 0, backfilled: 0 };
  }

  // 只统计需要处理的行，并按批读取，避免一次性把旧数据全部载入内存。
  const needsBackfill = sql`
    ${photos.deletedAt} IS NULL AND
    ${photos.dominantColors} IS NOT NULL
  `;
  const totalRow = db
    .select({ count: sql<number>`count(*)` })
    .from(photos)
    .where(needsBackfill)
    .get();
  const total = Number(totalRow?.count ?? 0);
  if (total === 0) {
    console.log("[AI] Color backfill: 0 photos need backfill (all up to date)");
    try {
      await withVectorDbOperation(() => {
        if (colorTable === backfillTable) {
          db.run(
            sql`INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES ('color_vectors_backfilled', 'true', ${Date.now()})`
          );
        }
      });
    } catch (err: unknown) {
      console.error(
        "[AI] Color backfill completion marker failed:",
        getErrorMessage(err)
      );
    }
    return { total: 0, backfilled: 0 };
  }

  const BATCH = 100;
  let backfilled = 0;
  let failed = 0;

  let cursor = 0;
  while (cursor >= 0 && db === getDatabase()) {
    const batch = db
      .select({
        id: photos.id,
        dominantColors: photos.dominantColors,
        analysisGeneration: photos.analysisGeneration,
        contentRevision: photos.contentRevision,
      })
      .from(photos)
      .where(and(needsBackfill, sql`${photos.id} > ${cursor}`))
      .orderBy(photos.id)
      .limit(BATCH)
      .all();
    if (!batch.length) {
      break;
    }
    cursor = batch.at(-1)?.id ?? -1;
    const entries: ColorVectorEntry[] = [];

    for (const row of batch) {
      try {
        if (!row.dominantColors) {
          failed++;
          continue;
        }
        const palette = JSON.parse(row.dominantColors) as Array<{
          r: number;
          g: number;
          b: number;
          weight: number;
        }>;
        const color = palette[0];
        if (!color) {
          failed++;
          continue;
        }
        const hasValidChannels = [color.r, color.g, color.b].every(
          (channel) =>
            typeof channel === "number" &&
            Number.isFinite(channel) &&
            channel >= 0 &&
            channel <= 255
        );
        if (!hasValidChannels) {
          failed++;
          continue;
        }
        entries.push({
          photoId: row.id,
          r: color.r,
          g: color.g,
          b: color.b,
          analysisGeneration: row.analysisGeneration,
          contentRevision: row.contentRevision,
        });
      } catch {
        failed++;
      }
    }

    if (entries.length > 0) {
      try {
        const written = await withVectorDbOperation(async () => {
          if (colorTable !== backfillTable) {
            return false;
          }
          await upsertColorVectors(entries);
          return db
            .select({
              id: photos.id,
              generation: photos.analysisGeneration,
              revision: photos.contentRevision,
            })
            .from(photos)
            .where(
              and(
                inArray(
                  photos.id,
                  entries.map((e) => e.photoId)
                ),
                isNull(photos.deletedAt),
                eq(photos.contentRevision, photos.colorRevision)
              )
            )
            .all()
            .filter((row) =>
              entries.some(
                (e) =>
                  e.photoId === row.id &&
                  e.analysisGeneration === row.generation &&
                  e.contentRevision === row.revision
              )
            ).length;
        });
        if (written === false) {
          return { total, backfilled };
        }
        backfilled += written;
      } catch (err: unknown) {
        failed += entries.length;
        console.error(
          "[AI] Color backfill batch failed:",
          getErrorMessage(err)
        );
      }
    }

    // 避免长时间阻塞
    await new Promise((r) => setTimeout(r, 0));
  }

  // 只有每一行都成功写入且完成标记本身写入成功时，才宣布回填完成。
  if (failed === 0 && backfilled === total) {
    try {
      await withVectorDbOperation(() => {
        if (colorTable === backfillTable) {
          db.run(
            sql`INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES ('color_vectors_backfilled', 'true', ${Date.now()})`
          );
        }
      });
    } catch (err: unknown) {
      console.error(
        "[AI] Color backfill completion marker failed:",
        getErrorMessage(err)
      );
    }
  }

  console.log(
    `[AI] Color vector backfill: ${backfilled}/${total}${failed > 0 ? ` (${failed} failed)` : ""}`
  );
  return { total, backfilled };
}
