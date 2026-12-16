import path from "node:path";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { BrowserWindow } from "electron";
import { getDatabase } from "@/db";
import { exifData, folders, photos, photoTags } from "@/db/schema";
import { invalidateCountCache } from "@/ipc/photos/handlers/listing";
import { invalidateIndexStatsCache } from "@/ipc/photos/handlers/stats";
import {
  drainVectorRemovals,
  queueVectorRemoval,
} from "@/services/ai/removal-journal";
import { deleteColorVectors, deletePhotoVectors } from "@/services/ai-embedder";
import { requestAutoIndex } from "@/services/ai-index-scheduler";
import { reloadFolderMatcher } from "@/services/folder-matcher";
import {
  type IndexProgress,
  scanFolder as scanFolderService,
  stopScanning as stopScanningService,
  watchFolder,
} from "@/services/indexer";
import { cleanThumbnails, idBatches } from "@/services/library-batches";
import { getSetting, setSetting } from "@/services/settings-manager";
import { deletePhotoThumbnails } from "@/services/thumbnailer";
import { importPathKey, normalizeImportFolderPath } from "@/utils/import-path";
import { notifyLibraryChange } from "./library-change";
import { isLibraryForegroundBusy } from "./library-foreground";
import { librarySourceIsPaused } from "./library-source";

// ── Types ──────────────────────────────────────────────────────────

export type ImportTaskStatus =
  | "queued"
  | "scanning"
  | "embedding"
  | "done"
  | "failed"
  | "cancelled";

export interface ImportTask {
  error?: string;
  /** Processing/write failures, included in skipped for compatibility. */
  failed?: number;
  folderPath: string;
  /** Unique id — timestamp of enqueue. */
  id: number;
  inaccessible?: number;
  missing?: number;
  moved?: number;
  /** Number of photos newly indexed by this task. */
  newPhotoCount?: number;
  offline?: number;
  /** Result from scanFolderService, set once scanning completes. */
  photoCount?: number;
  /** 1-based position in queue (only meaningful while status === "queued"). */
  position: number;
  /** Number of supported files that could not be indexed. */
  skipped?: number;
  source?: "user" | "background";
  status: ImportTaskStatus;
  updated?: number;
}

export interface ImportQueueStatus {
  /** The task currently being processed, if any. */
  current: ImportTask | null;
  /** History — all completed / failed / cancelled tasks. */
  history: ImportTask[];
  pending: ImportTask[];
}

// ── State ───────────────────────────────────────────────────────────

const queue: ImportTask[] = [];
const history: ImportTask[] = [];
let current: ImportTask | null = null;
let running = false;
let nextId = 1;
let suspending = false;
let recoveryStarted = false;
let activeScan: Promise<boolean> | null = null;
let queueGeneration = 0;
let backgroundWait: ReturnType<typeof setTimeout> | undefined;
const RECOVERY_KEY = "imports.unfinishedRoots";

function clearBackgroundWait(): void {
  clearTimeout(backgroundWait);
  backgroundWait = undefined;
}

function scheduleProcessNext(): void {
  if (running || suspending) {
    return;
  }
  const generation = queueGeneration;
  setImmediate(() => {
    if (generation === queueGeneration && !suspending) {
      processNext();
    }
  });
}

function waitForBackgroundTurn(): void {
  if (backgroundWait) {
    return;
  }
  const generation = queueGeneration;
  backgroundWait = setTimeout(() => {
    if (generation !== queueGeneration || suspending) {
      return;
    }
    backgroundWait = undefined;
    processNext();
  }, 100);
  backgroundWait.unref?.();
}

function readUnfinishedRoots(): string[] {
  const value = getSetting(RECOVERY_KEY);
  if (value === null) {
    // Upgrade recovery for imports interrupted before the journal existed.
    return getDatabase()
      .select({ path: folders.path })
      .from(folders)
      .where(
        and(
          isNull(folders.lastScannedAt),
          isNull(folders.parentId),
          eq(folders.explicitOnly, false)
        )
      )
      .all()
      .map((folder) => folder.path);
  }
  const roots: unknown = JSON.parse(value);
  if (
    !(Array.isArray(roots) && roots.every((root) => typeof root === "string"))
  ) {
    throw new Error("Invalid unfinished import journal");
  }
  return roots;
}

function rememberRoot(folderPath: string, unfinished: boolean): void {
  const roots = readUnfinishedRoots().filter(
    (root) => importPathKey(root) !== importPathKey(folderPath)
  );
  if (unfinished) {
    roots.push(folderPath);
  }
  setSetting(RECOVERY_KEY, JSON.stringify(roots));
}

/** Removing a registered folder must also discard its deferred recovery. */
export function forgetInterruptedImports(folderPaths: string[]): void {
  const removed = new Set(folderPaths.map(importPathKey));
  setSetting(
    RECOVERY_KEY,
    JSON.stringify(
      readUnfinishedRoots().filter((root) => !removed.has(importPathKey(root)))
    )
  );
}

/** Reconcile only interrupted roots, never rescan every library on startup. */
export function resumeInterruptedImports(): void {
  if (suspending) {
    // The registry can restart in-process when the data directory changes.
    // Its stop hook drains the old scan before we restore the new profile.
    suspending = false;
    recoveryStarted = false;
    queue.length = 0;
  }
  if (recoveryStarted) {
    return;
  }
  recoveryStarted = true;
  const roots = readUnfinishedRoots();
  setSetting(RECOVERY_KEY, JSON.stringify(roots));
  for (const folderPath of roots) {
    try {
      enqueueImport(folderPath);
    } catch (error) {
      // Keep unavailable roots durable, but try only once per application run.
      history.push({
        id: nextId++,
        folderPath,
        position: 0,
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  broadcast();
}

/** Shutdown is suspension, not the user's explicit cancel-and-rollback action. */
export function suspendImportsForShutdown(): void {
  suspending = true;
  queueGeneration++;
  clearBackgroundWait();
  stopScanningService();
}

export async function stopImports(): Promise<void> {
  suspendImportsForShutdown();
  await activeScan?.catch(() => undefined);
}

function broadcast(): void {
  const status: ImportQueueStatus = {
    pending: queue.map((t, i) => ({ ...t, position: i + 1 })),
    current: current ? { ...current } : null,
    history: history.slice(-20),
  };

  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send("import-queue-status", status);
  }
}

function dequeueTask(): ImportTask | null {
  const userIndex = queue.findIndex((task) => task.source !== "background");
  const [task] = queue.splice(userIndex < 0 ? 0 : userIndex, 1);
  if (!task) {
    return null;
  }
  for (let i = 0; i < queue.length; i++) {
    queue[i].position = i + 1;
  }
  return task;
}

// ── Cancel cleanup ──────────────────────────────────────────────────

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Cancellation cleanup must remove photos, vectors, thumbnails, and folders in one lifecycle path.
async function cleanupCancelledImport(
  folderId: number,
  newPhotoIds: number[],
  folderExisted: boolean,
  createdFolderIds: number[]
): Promise<void> {
  const db = getDatabase();

  if (newPhotoIds.length > 0) {
    const records = idBatches(newPhotoIds).flatMap((chunk) =>
      db
        .select({ id: photos.id, path: photos.path })
        .from(photos)
        .where(inArray(photos.id, chunk))
        .all()
    );

    db.transaction(() => {
      queueVectorRemoval(db, newPhotoIds);
      for (const chunk of idBatches(newPhotoIds)) {
        db.delete(exifData).where(inArray(exifData.photoId, chunk)).run();
        db.delete(photoTags).where(inArray(photoTags.photoId, chunk)).run();
        db.delete(photos).where(inArray(photos.id, chunk)).run();
      }
    });
    await Promise.allSettled([
      drainVectorRemovals(db, deletePhotoVectors, deleteColorVectors),
      cleanThumbnails(
        records.map((r) => r.path),
        deletePhotoThumbnails
      ),
    ]);
  }
  const created = new Set(createdFolderIds);
  if (!folderExisted) {
    const descendantIds: number[] = [];
    const visited = new Set<number>([folderId]);
    const bfsQueue = [folderId];

    while (bfsQueue.length > 0) {
      const cur = bfsQueue.shift();
      if (cur == null) {
        break;
      }
      const children = db
        .select({ id: folders.id })
        .from(folders)
        .where(eq(folders.parentId, cur))
        .all();
      for (const child of children) {
        if (visited.has(child.id)) {
          continue;
        }
        visited.add(child.id);
        descendantIds.push(child.id);
        bfsQueue.push(child.id);
      }
    }

    for (const fid of [...descendantIds.reverse(), folderId]) {
      const hasPhotos = db
        .select({ id: photos.id })
        .from(photos)
        .where(eq(photos.folderId, fid))
        .get();
      const hasChildren = db
        .select({ id: folders.id })
        .from(folders)
        .where(eq(folders.parentId, fid))
        .get();
      if (
        !(hasPhotos || hasChildren) &&
        (fid === folderId || created.has(fid))
      ) {
        db.delete(folders).where(eq(folders.id, fid)).run();
      }
    }
    reloadFolderMatcher();
  } else if (createdFolderIds.length > 0) {
    for (const fid of [...createdFolderIds].reverse()) {
      const hasPhotos = db
        .select({ id: photos.id })
        .from(photos)
        .where(eq(photos.folderId, fid))
        .get();
      if (!hasPhotos) {
        db.delete(folders).where(eq(folders.id, fid)).run();
      }
    }
    reloadFolderMatcher();
  }
}

// ── Phase runners ───────────────────────────────────────────────────

function createScanProgressReporter(task: ImportTask) {
  const intervalMs = 100;
  let pending: IndexProgress | undefined;
  let lastPhase: IndexProgress["phase"] | undefined;
  let lastSentAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!pending) {
      return;
    }
    const progress = pending;
    pending = undefined;
    lastPhase = progress.phase;
    lastSentAt = performance.now();
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send("scan-progress", {
        ...progress,
        taskId: task.id,
        source: task.source,
      });
    }
  };
  return {
    report(progress: IndexProgress) {
      pending = progress;
      const remaining = intervalMs - (performance.now() - lastSentAt);
      if (
        progress.phase !== lastPhase ||
        progress.phase === "complete" ||
        remaining <= 0
      ) {
        flush();
      } else if (!timer) {
        timer = setTimeout(flush, remaining);
        timer.unref?.();
      }
    },
    finish: flush,
  };
}

async function runScanPhase(task: ImportTask): Promise<boolean> {
  const reporter = createScanProgressReporter(task);
  let result: Awaited<ReturnType<typeof scanFolderService>>;
  try {
    result = await scanFolderService(task.folderPath, reporter.report, {
      background: task.source === "background",
    });
  } finally {
    // Finish or failure must not leave a timer publishing into the next task.
    reporter.finish();
  }

  if (suspending) {
    return false;
  }
  if (result.cancelled) {
    if (task.source !== "background") {
      await cleanupCancelledImport(
        result.folderId,
        result.newPhotoIds,
        result.folderExisted,
        result.createdFolderIds
      );
    }
    task.status = "cancelled";
    if (task.source !== "background") {
      rememberRoot(task.folderPath, false);
    }
    history.push(task);
    return false;
  }

  task.photoCount = result.photoIds.length;
  task.newPhotoCount = result.newPhotoIds.length;
  task.skipped = result.skipped;
  task.failed = result.failed ?? 0;
  task.moved = result.moved;
  task.updated = result.updated;
  task.missing = result.missing;
  task.offline = result.offline;
  task.inaccessible = result.inaccessible;
  if (result.incomplete) {
    task.error = "Directory check incomplete";
  }

  watchFolder(task.folderPath, notifyLibraryChange);

  if (result.newPhotoIds.length > 0) {
    notifyLibraryChange(null, "add");
    requestAutoIndex("folder-scan");
  } else if (
    result.moved ||
    result.updated ||
    result.sourceChanges ||
    result.incomplete
  ) {
    notifyLibraryChange(null, result.updated ? "update" : "status");
  }

  return true;
}

// ── Consumer ───────────────────────────────────────────────────────

async function processNext(): Promise<void> {
  if (running || suspending) {
    return;
  }

  if (
    queue.length > 0 &&
    queue.every((task) => task.source === "background") &&
    isLibraryForegroundBusy()
  ) {
    waitForBackgroundTurn();
    return;
  }
  clearBackgroundWait();

  const task = dequeueTask();
  if (!task) {
    running = false;
    current = null;
    broadcast();
    requestAutoIndex("scan-queue-idle");
    return;
  }

  running = true;
  task.status = "scanning";
  current = task;
  broadcast();

  try {
    activeScan = runScanPhase(task);
    const ok = await activeScan;
    if (!ok) {
      return;
    }
    task.status = task.error ? "failed" : "done";
    if (task.source !== "background") {
      rememberRoot(task.folderPath, false);
    }
    import("@/services/advanced-exif")
      .then(({ scheduleAdvancedExifEnrichment }) =>
        scheduleAdvancedExifEnrichment(1000)
      )
      .catch(() => undefined);
    history.push(task);
  } catch (err: unknown) {
    if (suspending) {
      return;
    }
    task.status = "failed";
    task.error = err instanceof Error ? err.message : String(err);
    history.push(task);
  } finally {
    // Flush IPC-level COUNT cache so the frontend sees accurate totals
    // immediately after import finishes — no stale counts from before
    // the task started.
    current = null;
    running = false;
    activeScan = null;
    if (!suspending) {
      invalidateCountCache();
      invalidateIndexStatsCache();
      broadcast();
      processNext();
    }
  }
}

// ── Public API ─────────────────────────────────────────────────────

/** Explicit file imports join the normal AI scheduler without scanning folders. */
export function requestExplicitFileEmbedding(): void {
  requestAutoIndex("explicit-files");
}

/**
 * Enqueue a folder for import.
 * Returns immediately with the queued task — the frontend is unblocked.
 */
export function enqueueImport(
  folderPath: string,
  source: "user" | "background" = "user"
): ImportTask {
  if (suspending) {
    throw new Error("Application is shutting down");
  }
  if (librarySourceIsPaused(folderPath)) {
    throw new Error("LIBRARY_SOURCE_BUSY");
  }
  // Reconciliation receives previously registered paths. Keep a disconnected
  // root queued so its existing records can be marked offline.
  const resolved =
    source === "background"
      ? path.resolve(folderPath)
      : normalizeImportFolderPath(folderPath);
  const resolvedKey = importPathKey(resolved);

  const duplicate = queue.find(
    (t) => importPathKey(t.folderPath) === resolvedKey
  );
  if (duplicate) {
    if (source === "user" && duplicate.source === "background") {
      duplicate.source = "user";
      rememberRoot(resolved, true);
      clearBackgroundWait();
      scheduleProcessNext();
    }
    return duplicate;
  }
  if (
    current &&
    importPathKey(current.folderPath) === resolvedKey &&
    current.status === "scanning" &&
    !(source === "user" && current.source === "background")
  ) {
    return current;
  }

  const task: ImportTask = {
    id: nextId++,
    source,
    folderPath: resolved,
    status: "queued",
    position: queue.length + 1,
  };

  // Persist before acknowledging/enqueuing, including tasks not yet started.
  if (source === "user") {
    rememberRoot(resolved, true);
  }
  queue.push(task);
  broadcast();

  if (source === "user") {
    clearBackgroundWait();
  }
  // Preserve the queued acknowledgement while allowing user work past a wait.
  scheduleProcessNext();

  return task;
}

/** Cancel all queued (not-yet-started) tasks. The currently-running task is not affected. */
export function cancelQueuedImports(): ImportTask[] {
  clearBackgroundWait();
  const cancelled = queue.splice(0, queue.length);
  for (const t of cancelled) {
    if (t.source !== "background") {
      rememberRoot(t.folderPath, false);
    }
    t.status = "cancelled";
    history.push(t);
  }
  broadcast();
  return cancelled;
}

/** Cancel the currently-running task and clear the queue. */
export function cancelAllImports(): void {
  cancelQueuedImports();
  if (
    current &&
    (current.status === "scanning" || current.status === "embedding")
  ) {
    stopScanningService();
  }
}

/** Cancel only the currently scanning folder. Pending imports continue. */
export function cancelCurrentImport(): boolean {
  if (!current || current.status !== "scanning") {
    return false;
  }
  stopScanningService();
  return true;
}

/** Get the full queue snapshot. */
export function getImportQueueStatus(): ImportQueueStatus {
  return {
    pending: queue.map((t, i) => ({ ...t, position: i + 1 })),
    current: current ? { ...current } : null,
    history: history.slice(-20),
  };
}

/** Check whether a folder path is currently being imported or queued. */
export function isFolderImporting(folderPath: string): boolean {
  let resolved: string;
  try {
    resolved = normalizeImportFolderPath(folderPath);
  } catch {
    return false;
  }
  const resolvedKey = importPathKey(resolved);
  if (
    current &&
    importPathKey(current.folderPath) === resolvedKey &&
    (current.status === "queued" ||
      current.status === "scanning" ||
      current.status === "embedding")
  ) {
    return true;
  }
  return queue.some((t) => importPathKey(t.folderPath) === resolvedKey);
}

/** A shared scan owner keeps background reconciliation behind user imports. */
export function isImportQueueBusy(): boolean {
  return running || queue.length > 0;
}
