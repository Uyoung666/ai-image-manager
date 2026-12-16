import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { BrowserWindow } from "electron";
import { exiftool } from "exiftool-vendored";
import { getDatabase } from "@/db";
import { advancedExifData, photos } from "@/db/schema";
import {
  normalizeAdvancedExif,
  sanitizeVendorTags,
} from "@/services/advanced-exif-normalizer";
import {
  aiSourceReady,
  capturePhotoWorkFile,
  type PhotoWorkVersion,
  photoWorkFileUnchanged,
  photoWorkVersionColumns,
  photoWorkVersionMatch,
} from "@/services/ai/photo-version";
import {
  type AdvancedExifProgress,
  CONTENT_CREDENTIALS_PARSER_VERSION,
  type PhotoMetadata,
} from "@/types/photo-metadata";
import { registerGalleryCleanup } from "@/utils/gallery-lifecycle";
import { isEmbedding } from "./ai/state";
import { isLibraryForegroundBusy } from "./library-foreground";

export const ADVANCED_EXIF_PARSER_VERSION = CONTENT_CREDENTIALS_PARSER_VERSION;

let running = false;
let paused = false;
let scheduled = false;
let rescanRequested = false;
let generation = 0;
let scheduleTimer: ReturnType<typeof setTimeout> | undefined;
let progress: AdvancedExifProgress = {
  failed: 0,
  paused: false,
  processed: 0,
  running: false,
  total: 0,
};

function broadcast(): void {
  progress = { ...progress, paused, running };
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send("advanced-exif-progress", progress);
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function serializedMetadata(metadata: PhotoMetadata) {
  return {
    vendor: metadata.vendor,
    captureMode: (metadata.capture.captureMode as string | null) ?? null,
    exposureProgram:
      (metadata.standard.exposureProgram as string | null) ?? null,
    meteringMode: (metadata.standard.meteringMode as string | null) ?? null,
    whiteBalance: (metadata.standard.whiteBalance as string | null) ?? null,
    focusMode: (metadata.autofocus.focusMode as string | null) ?? null,
    focusArea: (metadata.autofocus.focusArea as string | null) ?? null,
    subjectTarget: (metadata.autofocus.subjectTarget as string | null) ?? null,
    eyeDetection: (metadata.autofocus.eyeDetection as boolean | null) ?? null,
    tracking: (metadata.autofocus.tracking as boolean | null) ?? null,
    driveMode: (metadata.capture.driveMode as string | null) ?? null,
    stabilizationMode:
      (metadata.processing.stabilizationMode as string | null) ?? null,
    computationalMode:
      (metadata.processing.computationalMode as string | null) ?? null,
    inCameraLook: (metadata.processing.inCameraLook as string | null) ?? null,
    provenanceStatus: metadata.provenance.status,
    provenanceIssuer: null,
    normalizedJson: JSON.stringify({ ...metadata, vendorRaw: undefined }),
    vendorRawJson: JSON.stringify(sanitizeVendorTags(metadata.vendorRaw)),
  };
}

async function importQueueBusy(): Promise<boolean> {
  try {
    const { getImportQueueStatus } = await import("@/services/import-queue");
    const status = getImportQueueStatus();
    return Boolean(
      status.current &&
        ["scanning", "embedding"].includes(status.current.status)
    );
  } catch {
    return false;
  }
}

async function waitUntilAvailable(expectedGeneration: number): Promise<void> {
  while (
    expectedGeneration === generation &&
    (paused || isLibraryForegroundBusy() || (await importQueueBusy()))
  ) {
    broadcast();
    await delay(500);
  }
}

async function enrichPhoto(
  photo: PhotoWorkVersion,
  expectedGeneration: number,
  commits: Array<() => void>
): Promise<void> {
  const db = getDatabase();
  const isCurrent = () =>
    expectedGeneration === generation &&
    db === getDatabase() &&
    Boolean(
      db
        .select({ id: photos.id })
        .from(photos)
        .where(photoWorkVersionMatch(photo))
        .get()
    );
  if (!isCurrent()) {
    return;
  }
  await capturePhotoWorkFile(photo);
  if (!isCurrent()) {
    return;
  }
  try {
    if (!((await photoWorkFileUnchanged(photo)) && isCurrent())) {
      throw new Error("Source changed before metadata read");
    }
    const raw = (await exiftool.readRaw(photo.path, {
      readArgs: ["-G1", "-a", "-s", "-struct"],
    })) as Record<string, unknown>;
    if (!((await photoWorkFileUnchanged(photo)) && isCurrent())) {
      return;
    }
    const metadata = normalizeAdvancedExif(raw);
    const serialized = serializedMetadata(metadata);
    const hasAdvancedValue = [
      serialized.captureMode,
      serialized.focusMode,
      serialized.subjectTarget,
      serialized.computationalMode,
      serialized.inCameraLook,
      serialized.vendor,
    ].some(Boolean);

    commits.push(() => {
      if (!isCurrent()) {
        return;
      }
      db.update(advancedExifData)
        .set({
          ...serialized,
          status: hasAdvancedValue ? "complete" : "partial",
          parserVersion: ADVANCED_EXIF_PARSER_VERSION,
          enrichedAt: Date.now(),
          errorMessage: null,
        })
        .where(eq(advancedExifData.photoId, photo.id))
        .run();
    });
  } catch (error) {
    if (!isCurrent()) {
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    commits.push(() => {
      if (!isCurrent()) {
        return;
      }
      db.update(advancedExifData)
        .set({
          status: "failed",
          parserVersion: ADVANCED_EXIF_PARSER_VERSION,
          enrichedAt: Date.now(),
          errorMessage: message.slice(0, 500),
        })
        .where(eq(advancedExifData.photoId, photo.id))
        .run();
    });
    throw error;
  }
}

function pendingPhotos(cursor: number) {
  const db = getDatabase();
  return db
    .select({ ...photoWorkVersionColumns, folderId: photos.folderId })
    .from(photos)
    .leftJoin(advancedExifData, eq(advancedExifData.photoId, photos.id))
    .where(
      and(
        aiSourceReady,
        sql`${photos.id} > ${cursor}`,
        or(
          isNull(advancedExifData.photoId),
          lt(advancedExifData.parserVersion, ADVANCED_EXIF_PARSER_VERSION),
          eq(advancedExifData.status, "pending"),
          eq(advancedExifData.status, "processing")
        )
      )
    )
    .orderBy(photos.id)
    .limit(128)
    .all();
}

let enrichment: Promise<AdvancedExifProgress> | undefined;
export function runAdvancedExifEnrichment(): Promise<AdvancedExifProgress> {
  if (enrichment) {
    return enrichment;
  }
  const expected = generation;
  const task = enrichPending().finally(() => {
    if (enrichment === task) {
      enrichment = undefined;
    }
    if (expected === generation && running) {
      running = false;
      scheduled = false;
      broadcast();
    }
  });
  enrichment = task;
  return task;
}

async function enrichPending(): Promise<AdvancedExifProgress> {
  if (running) {
    return progress;
  }
  running = true;
  scheduled = false;
  const expectedGeneration = generation;
  const db = getDatabase();
  const current = () =>
    expectedGeneration === generation && db === getDatabase();
  const total =
    db
      .select({ count: sql<number>`count(*)` })
      .from(photos)
      .leftJoin(advancedExifData, eq(advancedExifData.photoId, photos.id))
      .where(
        and(
          aiSourceReady,
          or(
            isNull(advancedExifData.photoId),
            lt(advancedExifData.parserVersion, ADVANCED_EXIF_PARSER_VERSION),
            eq(advancedExifData.status, "pending"),
            eq(advancedExifData.status, "processing")
          )
        )
      )
      .get()?.count ?? 0;
  const folderIds = new Set<number>();
  progress = {
    failed: 0,
    paused,
    processed: 0,
    running: true,
    total,
  };
  broadcast();

  let cursor = 0;
  let lastBroadcast = performance.now();
  async function processGroup(group: ReturnType<typeof pendingPhotos>) {
    await waitUntilAvailable(expectedGeneration);
    if (!current()) {
      return;
    }

    db.transaction(() => {
      for (const photo of group) {
        if (
          !db
            .select({ id: photos.id })
            .from(photos)
            .where(photoWorkVersionMatch(photo))
            .get()
        ) {
          continue;
        }
        db.insert(advancedExifData)
          .values({
            photoId: photo.id,
            parserVersion: ADVANCED_EXIF_PARSER_VERSION,
            status: "processing",
          })
          .onConflictDoUpdate({
            target: advancedExifData.photoId,
            set: { status: "processing", errorMessage: null },
          })
          .run();
      }
    });
    let index = 0;
    const commits: Array<() => void> = [];
    while (index < group.length && current()) {
      await waitUntilAvailable(expectedGeneration);
      if (!current()) {
        return;
      }
      const batch = group.slice(index, index + (isEmbedding ? 1 : 2));
      index += batch.length;
      await Promise.all(
        batch.map(async (photo) => {
          try {
            await enrichPhoto(photo, expectedGeneration, commits);
          } catch {
            if (current()) {
              progress.failed++;
            }
          }
          if (current()) {
            progress.processed++;
            if (photo.folderId !== null) {
              folderIds.add(photo.folderId);
            }
          }
        })
      );
      if (current() && performance.now() - lastBroadcast >= 250) {
        lastBroadcast = performance.now();
        broadcast();
      }
    }
    if (!current()) {
      return;
    }
    db.transaction(() => {
      for (const commit of commits) {
        commit();
      }
    });
  }
  while (current()) {
    const page = pendingPhotos(cursor);
    if (!page.length) {
      break;
    }
    cursor = page.at(-1)?.id ?? cursor;
    for (let start = 0; start < page.length; start += 16) {
      await processGroup(page.slice(start, start + 16));
      if (!current()) {
        return progress;
      }
      await delay(0);
    }
  }
  if (!current()) {
    return progress;
  }
  try {
    if (folderIds.size) {
      const { detectAffectedSequences } = await import("./photo-sequences");
      await detectAffectedSequences([...folderIds], current, () =>
        waitUntilAvailable(expectedGeneration)
      );
    }
  } catch {
    // Sequence detection is an enhancement; an EXIF pass must still succeed.
  }
  if (!current()) {
    return progress;
  }
  running = false;
  broadcast();
  if (rescanRequested) {
    rescanRequested = false;
    scheduleAdvancedExifEnrichment(250);
  }
  return progress;
}

export function scheduleAdvancedExifEnrichment(delayMs = 1000): void {
  if (scheduled || running) {
    if (running) {
      rescanRequested = true;
    }
    return;
  }
  scheduled = true;
  scheduleTimer = setTimeout(() => {
    scheduleTimer = undefined;
    runAdvancedExifEnrichment().catch(() =>
      console.warn("[Library] Metadata enrichment interrupted")
    );
  }, delayMs);
}

function invalidateEnrichment() {
  generation++;
  clearTimeout(scheduleTimer);
  scheduleTimer = undefined;
  running = false;
  scheduled = false;
  rescanRequested = false;
  paused = false;
  enrichment = undefined;
}
registerGalleryCleanup(invalidateEnrichment);

export async function stopAdvancedExifEnrichment() {
  const task = enrichment;
  invalidateEnrichment();
  await task?.catch(() => undefined);
}

export function pauseAdvancedExifEnrichment(): AdvancedExifProgress {
  paused = true;
  broadcast();
  return progress;
}

export function resumeAdvancedExifEnrichment(): AdvancedExifProgress {
  paused = false;
  broadcast();
  scheduleAdvancedExifEnrichment(0);
  return progress;
}

export function retryAdvancedExifFailures(): AdvancedExifProgress {
  getDatabase()
    .update(advancedExifData)
    .set({ status: "pending", errorMessage: null })
    .where(eq(advancedExifData.status, "failed"))
    .run();
  scheduleAdvancedExifEnrichment(0);
  return progress;
}

export function getAdvancedExifProgress(): AdvancedExifProgress {
  if (!running) {
    const db = getDatabase();
    const counts = db
      .select({
        failed: sql<number>`SUM(CASE WHEN ${advancedExifData.status} = 'failed' THEN 1 ELSE 0 END)`,
        processed: sql<number>`SUM(CASE WHEN ${advancedExifData.status} IN ('complete', 'partial', 'unsupported', 'failed') THEN 1 ELSE 0 END)`,
        total: sql<number>`COUNT(*)`,
      })
      .from(advancedExifData)
      .get();
    progress = {
      failed: counts?.failed ?? 0,
      paused,
      processed: counts?.processed ?? 0,
      running,
      total: counts?.total ?? 0,
    };
  }
  return progress;
}
