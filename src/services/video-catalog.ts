import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { BrowserWindow, nativeImage } from "electron";
import { exiftool } from "exiftool-vendored";
import { getDatabase } from "@/db";
import { folders, photos } from "@/db/schema";
import { VIDEO_IMPORT_SETTING, VIDEO_MIME_TYPES } from "@/types/media";
import { registerGalleryCleanup } from "@/utils/gallery-lifecycle";
import { createLogger } from "@/utils/logger";
import { isEmbedding } from "./ai/state";
import {
  getHttpServerAuthToken,
  getHttpServerPort,
  resolveLibraryVideo,
} from "./http-server";
import { isLibraryForegroundBusy } from "./library-foreground";
import { getSetting } from "./settings-manager";
import {
  readVideoCover,
  VIDEO_COVER_EDGE,
  VIDEO_COVER_VERSION,
  videoCoverPath,
} from "./video-cover-cache";

const log = createLogger("video-catalog");
let timer: ReturnType<typeof setTimeout> | undefined;
let worker: BrowserWindow | undefined;
let running = false;
let rerunRequested = false;
let generation = 0;

export function isVideoFile(file: string): boolean {
  return Object.hasOwn(VIDEO_MIME_TYPES, path.extname(file).toLowerCase());
}

export function videoImportEnabled(): boolean {
  return getSetting(VIDEO_IMPORT_SETTING) !== "false";
}

export function videoFileId(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath, { bigint: true });
    return stat.ino > 0n && stat.birthtimeNs > 0n
      ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
      : null;
  } catch {
    return null;
  }
}

export function videoFileInfo(
  stat: Pick<fs.Stats, "size" | "mtimeMs" | "ctimeMs">
) {
  return {
    sourceSize: stat.size,
    sourceMtimeMs: stat.mtimeMs,
    sourceCtimeMs: stat.ctimeMs,
    fileSize: stat.size,
  };
}

interface MovedVideo extends ReturnType<typeof videoFileInfo> {
  filename: string;
  folderId: number | null;
  path: string;
  videoFileId?: string | null;
}

export async function reattachMovedVideo(
  db: ReturnType<typeof getDatabase>,
  incoming: MovedVideo,
  current: () => boolean
): Promise<number | null> {
  if (!incoming.videoFileId) {
    return null;
  }
  const rows = db
    .select()
    .from(photos)
    .where(
      and(
        eq(photos.videoFileId, incoming.videoFileId),
        eq(photos.mediaType, "video"),
        isNull(photos.deletedAt)
      )
    )
    .limit(2)
    .all();
  const previous = rows[0];
  if (
    rows.length !== 1 ||
    !previous ||
    previous.path === incoming.path ||
    previous.sourceSize !== incoming.sourceSize ||
    previous.sourceMtimeMs !== incoming.sourceMtimeMs
  ) {
    return null;
  }
  // Never turn a second hard link, an inaccessible path, or a copied file
  // into a catalogue move. The matching original must be demonstrably gone.
  const oldMissing = await fs.promises.lstat(previous.path).then(
    () => false,
    (error: NodeJS.ErrnoException) =>
      error.code === "ENOENT" || error.code === "ENOTDIR"
  );
  if (!(oldMissing && current())) {
    return null;
  }
  return db.transaction(() => {
    const claimed = db
      .select({ id: photos.id })
      .from(photos)
      .where(eq(photos.path, incoming.path))
      .get();
    if (claimed) {
      return claimed.id;
    }
    const result = db
      .update(photos)
      .set({
        path: incoming.path,
        filename: incoming.filename,
        folderId: incoming.folderId,
        sourceCtimeMs: incoming.sourceCtimeMs,
        sourceStatus: "available",
        sourceCheckedAt: Date.now(),
        sourceAvailableAt: Date.now(),
        sourceMissingAt: null,
        sourceErrorCode: null,
        fileRevision: previous.fileRevision + 1,
        videoPreviewRevision:
          previous.videoPreviewRevision === previous.fileRevision
            ? previous.fileRevision + 1
            : null,
      })
      .where(
        and(
          eq(photos.id, previous.id),
          eq(photos.path, previous.path),
          eq(photos.fileRevision, previous.fileRevision),
          isNull(photos.deletedAt)
        )
      )
      .run();
    if (result.changes === 0) {
      return null;
    }
    for (const id of new Set([previous.folderId, incoming.folderId])) {
      if (id !== null) {
        db.update(folders)
          .set({
            photoCount: sql`(SELECT count(*) FROM photos WHERE folder_id = ${id} AND deleted_at IS NULL)`,
          })
          .where(eq(folders.id, id))
          .run();
      }
    }
    scheduleVideoPreviews();
    return previous.id;
  });
}

function positive(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function codec(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, 100) || null : null;
}

async function readVideoMetadata(original: string) {
  const tags = (await exiftool
    .readRaw(original, {
      readArgs: [
        "-n",
        "-Duration",
        "-MediaDuration",
        "-ImageWidth",
        "-ImageHeight",
        "-Rotation",
        "-CompressorID",
        "-CodecID",
        "-AudioFormat",
        "-VideoFrameRate",
        "-AvgBitrate",
        "-VideoBitrate",
      ],
    })
    .catch(() => null)) as Record<string, unknown> | null;
  const width = positive(tags?.ImageWidth);
  const height = positive(tags?.ImageHeight);
  const rotation = Number(tags?.Rotation);
  const rotated = Math.abs(rotation % 180) === 90;
  const duration = positive(tags?.Duration ?? tags?.MediaDuration);
  return {
    width: rotated ? height : width,
    height: rotated ? width : height,
    durationMs: duration === null ? null : Math.round(duration * 1000),
    videoCodec: codec(tags?.CompressorID ?? tags?.CodecID),
    audioCodec: codec(tags?.AudioFormat),
    frameRate: positive(tags?.VideoFrameRate),
    videoBitrate: positive(tags?.VideoBitrate ?? tags?.AvgBitrate),
  };
}

// Run only fixed host code in the same origin as the authenticated video stream.
// The hidden sandboxed renderer has no preload, Node API, or external media access.
function captureFrame(streamUrl: string) {
  return `new Promise((resolve) => {
    const clip = document.createElement("video");
    const canvas = document.createElement("canvas");
    clip.muted = true;
    clip.preload = "auto";
    const timeout = setTimeout(() => finish(null), 5000);
    const finish = (result) => {
      clearTimeout(timeout);
      clip.removeAttribute("src");
      clip.load();
      resolve(result);
    };
    let retry = false;
    const takeFrame = () => {
      const width = clip.videoWidth;
      const height = clip.videoHeight;
      if (!(width && height)) return finish(null);
      const scale = Math.min(1, ${VIDEO_COVER_EDGE} / Math.max(width, height));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext("2d");
      context.drawImage(clip, 0, 0, canvas.width, canvas.height);
      if (!retry && clip.duration > 0.5) {
        const image = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let brightest = 0;
        for (let i = 0; i < image.length; i += 64) {
          brightest = Math.max(brightest, image[i], image[i+1], image[i+2]);
        }
        const next = Math.min(clip.duration * 0.5, 10);
        if (brightest < 18 && next > clip.currentTime + 0.1) {
          retry = true;
          clip.currentTime = next;
          return;
        }
      }
      finish({ width, height, durationMs: Number.isFinite(clip.duration) ? Math.round(clip.duration * 1000) : null,
        image: canvas.toDataURL("image/webp", 0.8).split(",")[1] });
    };
    clip.onerror = () => finish(null);
    clip.onseeked = takeFrame;
    clip.onloadeddata = () => {
      const time = Math.min(clip.duration * 0.1, 3);
      if (Number.isFinite(time) && time > 0) clip.currentTime = time;
      else takeFrame();
    };
    clip.src = ${JSON.stringify(streamUrl)};
  })`;
}

interface Frame {
  durationMs: number | null;
  height: number;
  image: string;
  width: number;
}

async function decodeFrame(
  id: number,
  expectedGeneration: number
): Promise<Frame | null> {
  const port = getHttpServerPort();
  if (!port || expectedGeneration !== generation) {
    return null;
  }
  const root = `http://127.0.0.1:${port}`;
  const token = new URLSearchParams({ token: getHttpServerAuthToken() });
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  worker = window;
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  const timeout = setTimeout(() => {
    if (!window.isDestroyed()) {
      window.destroy();
    }
  }, 6500);
  try {
    await window.loadURL(`${root}/video-preview?${token}`);
    token.set("id", String(id));
    return await window.webContents.executeJavaScript(
      captureFrame(`${root}/video-stream?${token}`)
    );
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    if (!window.isDestroyed()) {
      window.destroy();
    }
    worker = undefined;
  }
}

async function nativeCover(original: string) {
  if (process.platform !== "win32" || !nativeImage?.createThumbnailFromPath) {
    return null;
  }
  const sharp = (await import("sharp")).default;
  const thumbnail = await nativeImage.createThumbnailFromPath(original, {
    width: VIDEO_COVER_EDGE,
    height: VIDEO_COVER_EDGE,
  });
  return thumbnail.isEmpty()
    ? null
    : sharp(thumbnail.toPNG()).webp({ quality: 80 }).toBuffer();
}

function pendingVideo() {
  return getDatabase()
    .select()
    .from(photos)
    .where(
      and(
        eq(photos.mediaType, "video"),
        eq(photos.sourceStatus, "available"),
        isNull(photos.deletedAt),
        or(
          ne(photos.videoCoverVersion, VIDEO_COVER_VERSION),
          isNull(photos.videoPreviewRevision),
          ne(photos.videoPreviewRevision, photos.fileRevision)
        )
      )
    )
    .orderBy(photos.id)
    .get();
}

type PendingVideo = NonNullable<ReturnType<typeof pendingVideo>>;

function sameVideoSource(photo: PendingVideo, stat: fs.Stats | null) {
  return (
    stat?.isFile() &&
    stat.size === photo.sourceSize &&
    stat.mtimeMs === photo.sourceMtimeMs &&
    stat.ctimeMs === photo.sourceCtimeMs
  );
}

function statVideoSource(original: string | null): Promise<fs.Stats | null> {
  return original
    ? fs.promises.stat(original).catch(() => null)
    : Promise.resolve(null);
}

async function recoverVideoCover(photo: PendingVideo, legacy: boolean) {
  if (photo.videoPreviewRevision !== photo.fileRevision) {
    return null;
  }
  const cover = await readVideoCover(videoCoverPath(photo.id, legacy));
  // An orphaned cover is reusable only if it was written after the current
  // source revision. A still-linked cache can also survive a file rename.
  return cover &&
    (path.basename(photo.thumbnailPath ?? "") === path.basename(cover.file) ||
      (photo.sourceCtimeMs !== null &&
        photo.sourceMtimeMs !== null &&
        cover.stats.mtimeMs >=
          Math.max(photo.sourceCtimeMs, photo.sourceMtimeMs)))
    ? cover.file
    : null;
}

function writeVideoCover(id: number, thumbnail: Buffer): string {
  const file = videoCoverPath(id);
  if (!file) {
    throw new Error("Invalid video cover location");
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, thumbnail, { flag: "wx" });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return file;
}

function videoPreviewCondition(photo: PendingVideo) {
  return and(
    eq(photos.id, photo.id),
    eq(photos.path, photo.path),
    eq(photos.fileRevision, photo.fileRevision),
    photo.videoPreviewRevision === null
      ? isNull(photos.videoPreviewRevision)
      : eq(photos.videoPreviewRevision, photo.videoPreviewRevision),
    eq(photos.sourceStatus, "available"),
    isNull(photos.deletedAt)
  );
}

async function reuseCurrentVideoCover(
  photo: PendingVideo,
  original: string,
  expectedGeneration: number
): Promise<boolean> {
  const cached = await recoverVideoCover(photo, false);
  if (!cached) {
    return false;
  }
  const { notifyLibraryChange } = await import("./library-change");
  const verified = await statVideoSource(original);
  if (expectedGeneration !== generation) {
    return true;
  }
  const thumbnailPath = sameVideoSource(photo, verified)
    ? cached
    : photo.thumbnailPath;
  const result = getDatabase()
    .update(photos)
    .set({ videoCoverVersion: VIDEO_COVER_VERSION, thumbnailPath })
    .where(videoPreviewCondition(photo))
    .run();
  if (result.changes && thumbnailPath !== photo.thumbnailPath) {
    notifyLibraryChange(photo.id, "update", false);
  }
  return true;
}

async function planPreview(photo: PendingVideo, expectedGeneration: number) {
  const db = getDatabase();
  const original = resolveLibraryVideo(photo.id);
  const condition = videoPreviewCondition(photo);
  const before = await statVideoSource(original);
  if (expectedGeneration !== generation) {
    return;
  }
  const attempted = {
    videoCoverVersion: VIDEO_COVER_VERSION,
    videoPreviewRevision: photo.fileRevision,
  };
  if (!(original && sameVideoSource(photo, before))) {
    // Source reconciliation will schedule a new attempt for a changed file.
    db.update(photos).set(attempted).where(condition).run();
    return;
  }
  if (await reuseCurrentVideoCover(photo, original, expectedGeneration)) {
    return;
  }
  const legacy = await recoverVideoCover(photo, true);
  const { notifyLibraryChange } = await import("./library-change");
  if (expectedGeneration !== generation) {
    return;
  }
  if (legacy && legacy !== photo.thumbnailPath) {
    const result = db
      .update(photos)
      .set({ thumbnailPath: legacy })
      .where(condition)
      .run();
    if (result.changes) {
      notifyLibraryChange(photo.id, "update", false);
    }
  }
  const metadata = await readVideoMetadata(original);
  const frame = await decodeFrame(photo.id, expectedGeneration);
  let thumbnail: Buffer | null = frame
    ? Buffer.from(frame.image, "base64")
    : null;
  if (!thumbnail && expectedGeneration === generation) {
    thumbnail = await nativeCover(original).catch(() => null);
  }
  const latest = await statVideoSource(original);
  if (
    !(
      expectedGeneration === generation &&
      sameVideoSource(photo, latest) &&
      db.select({ id: photos.id }).from(photos).where(condition).get()
    )
  ) {
    if (expectedGeneration === generation) {
      // The watcher owns the new revision. Avoid repeatedly decoding a file that is still changing.
      db.update(photos).set(attempted).where(condition).run();
    }
    return;
  }
  const thumbnailPath = thumbnail
    ? writeVideoCover(photo.id, thumbnail)
    : legacy;
  db.update(photos)
    .set({
      ...metadata,
      durationMs: metadata.durationMs ?? frame?.durationMs ?? null,
      width: frame?.width ?? metadata.width,
      height: frame?.height ?? metadata.height,
      thumbnailPath,
      ...attempted,
    })
    .where(condition)
    .run();
  notifyLibraryChange(photo.id, "update", false);
}

export function scheduleVideoPreviews(delay = 500): void {
  if (running) {
    rerunRequested = true;
    return;
  }
  if (timer) {
    return;
  }
  const expectedGeneration = generation;
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: queue operations share the same generation and database lifecycle.
  timer = setTimeout(async () => {
    timer = undefined;
    if (expectedGeneration !== generation) {
      return;
    }
    running = true;
    let continueWork = false;
    try {
      const { isIndexing } = await import("./indexer");
      if (expectedGeneration !== generation) {
        return;
      }
      if (isLibraryForegroundBusy() || isIndexing() || !getHttpServerPort()) {
        continueWork = true;
        return;
      }
      const photo = pendingVideo();
      if (photo) {
        continueWork = true;
        try {
          await planPreview(photo, expectedGeneration);
        } catch (error) {
          log.warn({ error, id: photo.id }, "Video preview unavailable");
          if (expectedGeneration === generation) {
            getDatabase()
              .update(photos)
              .set({
                videoCoverVersion: VIDEO_COVER_VERSION,
                videoPreviewRevision: photo.fileRevision,
              })
              .where(videoPreviewCondition(photo))
              .run();
          }
        }
      }
    } catch (error) {
      log.warn({ error }, "Video preview queue unavailable");
    } finally {
      running = false;
      if (
        rerunRequested ||
        (continueWork && expectedGeneration === generation)
      ) {
        rerunRequested = false;
        scheduleVideoPreviews(isEmbedding ? 1500 : 500);
      }
    }
  }, delay);
  timer.unref?.();
}

export function requestVideoPreview(id: number): boolean {
  const result = getDatabase()
    .update(photos)
    .set({
      videoPreviewRevision: null,
      thumbnailPath: null,
    })
    .where(
      and(
        eq(photos.id, id),
        eq(photos.mediaType, "video"),
        eq(photos.sourceStatus, "available"),
        isNull(photos.deletedAt)
      )
    )
    .run();
  if (result.changes) {
    scheduleVideoPreviews();
  }
  return result.changes > 0;
}

/** A failed cache read gets one new extraction. When that fails there is no
 * cover path to invalidate again, until the source changes or the user retries. */
export async function repairVideoCover(
  id: number,
  failedPath: string,
  revision: number
) {
  const expectedGeneration = generation;
  const result = getDatabase()
    .update(photos)
    .set({ thumbnailPath: null, videoPreviewRevision: null })
    .where(
      and(
        eq(photos.id, id),
        eq(photos.thumbnailPath, failedPath),
        eq(photos.fileRevision, revision),
        eq(photos.mediaType, "video"),
        eq(photos.sourceStatus, "available"),
        isNull(photos.deletedAt)
      )
    )
    .run();
  if (result.changes) {
    scheduleVideoPreviews();
    const { notifyLibraryChange } = await import("./library-change");
    if (expectedGeneration === generation) {
      notifyLibraryChange(id, "update", false);
    }
  }
}

export function refreshVideoFile(
  row: Pick<
    typeof photos.$inferSelect,
    | "id"
    | "path"
    | "fileRevision"
    | "sourceSize"
    | "sourceMtimeMs"
    | "sourceCtimeMs"
  >,
  stat: fs.Stats
): boolean {
  if (
    row.sourceSize === stat.size &&
    row.sourceMtimeMs === stat.mtimeMs &&
    row.sourceCtimeMs === stat.ctimeMs
  ) {
    scheduleVideoPreviews();
    return false;
  }
  const result = getDatabase()
    .update(photos)
    .set({
      ...videoFileInfo(stat),
      videoFileId: videoFileId(row.path),
      thumbnailPath: null,
      durationMs: null,
      width: null,
      height: null,
      videoCodec: null,
      audioCodec: null,
      frameRate: null,
      videoBitrate: null,
      fileRevision: row.fileRevision + 1,
      contentRevision: row.fileRevision + 1,
      metadataRevision: row.fileRevision + 1,
    })
    .where(
      and(
        eq(photos.id, row.id),
        eq(photos.path, row.path),
        eq(photos.fileRevision, row.fileRevision),
        isNull(photos.deletedAt)
      )
    )
    .run();
  scheduleVideoPreviews();
  return result.changes > 0;
}

registerGalleryCleanup(() => {
  ++generation;
  rerunRequested = false;
  clearTimeout(timer);
  timer = undefined;
  if (worker && !worker.isDestroyed()) {
    worker.destroy();
  }
});
