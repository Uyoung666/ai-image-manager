/** @vitest-environment node */
import fs from "node:fs";
import path from "node:path";
import { call } from "@orpc/server";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import sharp from "sharp";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cullSessionPhotos,
  cullSessions,
  exifData,
  folders,
  photos,
} from "@/db/schema";
import { countCullSourcePhotos } from "@/ipc/cull/handlers";
import { getPhotoActionScope } from "@/ipc/photos/handlers/gallery-listing";
import { getStats } from "@/ipc/photos/handlers/stats";
import { planEmbeddingRetries } from "@/services/ai/embedding-refresh-retries";
import { listGalleryPhotos } from "@/services/gallery-listing";
import {
  getHttpServerAuthToken,
  startHttpServerEarly,
  stopHttpServer,
} from "@/services/http-server";
import { scanFolder } from "@/services/indexer";
import { cullEligible, staticEligible } from "@/services/media-eligibility";
import { deliveryPhotos } from "@/services/photo-delivery";
import { setSetting } from "@/services/settings-manager";
import {
  refreshVideoFile,
  scheduleVideoPreviews,
} from "@/services/video-catalog";
import { VIDEO_COVER_VERSION } from "@/services/video-cover-cache";
import { TestRuntime } from "@/tests/helpers/test-runtime";
import { makePreviewNewerThanSource } from "@/tests/helpers/thumbnail-fixture";
import {
  PHOTO_ACTION_IMAGE_REQUIRED,
  VIDEO_IMPORT_SETTING,
} from "@/types/media";
import { releaseGalleryResources } from "@/utils/gallery-lifecycle";
import { supportsMediaCapability } from "@/utils/media-capabilities";

const state = vi.hoisted(() => ({ db: undefined as unknown, data: "" }));
vi.mock("@/db", () => ({ getDatabase: () => state.db }));
vi.mock("@/utils/data-path", () => ({ getDataPath: () => state.data }));
vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => state.data },
  BrowserWindow: { getAllWindows: () => [] },
  nativeImage: {},
}));

let runtime: TestRuntime;
let sqlite: Database.Database;
let db: ReturnType<typeof drizzle>;
let source: string;
let folderId: number;
const fixture = path.resolve("src/tests/fixtures/video/sample-h264.mp4");

beforeEach(() => {
  runtime = new TestRuntime("video-library-unit");
  state.data = runtime.root;
  sqlite = new Database(":memory:");
  db = drizzle(sqlite);
  state.db = db;
  migrate(db, { migrationsFolder: "drizzle" });
  const root = path.join(runtime.root, "library");
  fs.mkdirSync(root);
  source = path.join(root, "sample.mp4");
  fs.copyFileSync(fixture, source);
  folderId = db
    .insert(folders)
    .values({ path: root, displayName: "Library" })
    .returning()
    .get().id;
});

afterEach(async () => {
  releaseGalleryResources();
  await stopHttpServer();
  sqlite.close();
  await runtime.cleanup();
});

it("keeps the original media type and format in recently deleted search results", async () => {
  const { listDeletedPhotos } = await import("@/ipc/photos/handlers/mutations");
  const deletedAt = Date.now();
  db.insert(photos)
    .values([
      {
        filename: "clip.mp4",
        path: source,
        mediaType: "video",
        format: "mp4",
        deletedAt,
      },
      { filename: "clip.gif", path: `${source}.gif`, format: "gif", deletedAt },
      { filename: "clip.jpg", path: `${source}.jpg`, format: "jpg" },
    ])
    .run();
  const result = await call(listDeletedPhotos, {
    query: "clip",
    sort: "name",
    order: "asc",
  });
  expect(result.items).toMatchObject([
    { mediaType: "image", format: "gif" },
    { mediaType: "video", format: "mp4" },
  ]);
  await expect(call(listDeletedPhotos, { limit: 201 })).rejects.toThrow();
});

it("keeps videos out of photo actions, and excludes unknown GIFs from photography actions", async () => {
  const [video, gif, photo, trashed] = db
    .insert(photos)
    .values([
      { filename: "clip.mp4", path: source, mediaType: "video", folderId },
      { filename: "animated.GIF", path: `${source}.GIF`, folderId },
      { filename: "still.jpg", path: `${source}.jpg`, folderId },
      {
        filename: "deleted.jpg",
        path: `${source}.deleted.jpg`,
        folderId,
        deletedAt: Date.now(),
      },
    ])
    .returning({ id: photos.id })
    .all();
  const ids = [video.id, photo.id, gif.id, trashed.id, photo.id];
  expect(await call(getPhotoActionScope, { ids })).toEqual({
    imageIds: [photo.id, gif.id],
    cullIds: [photo.id],
    staticAnalysisIds: [photo.id],
    selectedCount: 3,
    gifCount: 1,
    animatedGifCount: 0,
    unknownGifCount: 1,
    videoCount: 1,
  });
  expect(await call(countCullSourcePhotos, { photoIds: ids })).toBe(1);
  expect(await call(countCullSourcePhotos, { photoIds: [], folderId })).toBe(1);
  const { deletePhotos } = await import("@/ipc/photos/handlers/mutations");
  const session = db
    .insert(cullSessions)
    .values({ name: "Legacy", status: "completed" })
    .returning()
    .get();
  db.insert(cullSessionPhotos)
    .values(
      [gif, video].map(({ id }) => ({
        sessionId: session.id,
        photoId: id,
        status: "rejected",
      }))
    )
    .run();
  await expect(
    call(deletePhotos, { ids: [gif.id, video.id], cullSessionId: session.id })
  ).resolves.toMatchObject({ deleted: 0, succeededIds: [] });
  expect(
    db.select().from(photos).where(eq(photos.id, gif.id)).get()?.deletedAt
  ).toBeNull();
  expect(() => [...deliveryPhotos([photo.id, video.id])]).toThrow(
    PHOTO_ACTION_IMAGE_REQUIRED
  );
});

it("skips historical videos on startup, imports on demand, and leaves AI candidates unchanged", async () => {
  const root = path.dirname(source);
  await scanFolder(root, undefined, { background: true });
  expect(db.select().from(photos).all()).toHaveLength(0);
  const { newPhotoIds } = await scanFolder(root);
  expect(newPhotoIds).toHaveLength(1);
  const video = db
    .select()
    .from(photos)
    .where(eq(photos.id, newPhotoIds[0]))
    .get();
  expect(video).toMatchObject({
    mediaType: "video",
    isAiProcessed: false,
    phash: null,
    sourceHash: null,
  });
  expect(planEmbeddingRetries(db, Date.now()).hasWork).toBe(false);
  expect(
    listGalleryPhotos({ folderId, limit: 10, sort: "name", order: "asc" }).items
  ).toEqual([expect.objectContaining({ id: video?.id, mediaType: "video" })]);

  setSetting(VIDEO_IMPORT_SETTING, "false");
  fs.copyFileSync(fixture, path.join(root, "ignored.mov"));
  await scanFolder(root);
  expect(db.select().from(photos).all()).toHaveLength(1);
  expect(db.select().from(photos).get()?.sourceStatus).toBe("available");
});

it("keeps the same catalogue ID when a video is renamed on the same drive", async () => {
  const root = path.dirname(source);
  const { newPhotoIds } = await scanFolder(root);
  const moved = path.join(root, "renamed.mp4");
  fs.renameSync(source, moved);
  await scanFolder(root);
  expect(
    db.select({ id: photos.id, path: photos.path }).from(photos).all()
  ).toEqual([{ id: newPhotoIds[0], path: moved }]);
});

it("invalidates the old cover when the file is replaced at the same path", async () => {
  await scanFolder(path.dirname(source));
  const thumbnailPath = path.join(runtime.root, "video-covers", "1-cover.webp");
  db.update(photos)
    .set({ thumbnailPath, videoPreviewRevision: 0, videoCoverVersion: 1 })
    .run();
  const before = db.select().from(photos).get();
  if (!before) {
    throw new Error("Missing video after scan");
  }
  fs.appendFileSync(source, Buffer.from([0, 0, 0, 8, 102, 114, 101, 101]));
  expect(refreshVideoFile(before, fs.statSync(source))).toBe(true);
  expect(db.select().from(photos).get()).toMatchObject({
    id: before.id,
    fileRevision: before.fileRevision + 1,
    thumbnailPath: null,
  });
});

it.each([
  { variant: "legacy", version: 0, stale: false },
  { variant: "current-size", version: 1, stale: true },
])("checks the source revision before reusing an orphaned $variant cover", async ({
  version,
  stale,
}) => {
  const {
    newPhotoIds: [id],
  } = await scanFolder(path.dirname(source));
  const directory = path.join(runtime.root, "video-covers");
  fs.mkdirSync(directory);
  const cover = path.join(
    directory,
    version === 0 ? `${id}.webp` : `${id}-cover.webp`
  );
  const image = await sharp({
    create: { width: 64, height: 128, channels: 3, background: "red" },
  })
    .webp()
    .toBuffer();
  fs.writeFileSync(cover, image);
  if (stale) {
    fs.utimesSync(cover, new Date(0), new Date(0));
  } else {
    await makePreviewNewerThanSource(source, cover);
  }
  db.update(photos)
    .set({
      thumbnailPath: null,
      videoCoverVersion: version,
      videoPreviewRevision: 0,
    })
    .where(eq(photos.id, id))
    .run();
  await startHttpServerEarly();
  scheduleVideoPreviews(0);
  await vi.waitFor(
    () => {
      expect(db.select().from(photos).get()).toMatchObject({
        thumbnailPath: stale ? null : cover,
        videoCoverVersion: VIDEO_COVER_VERSION,
      });
    },
    { timeout: 2000 }
  );
});

it("serves real file ranges only for an authenticated, active video ID", async () => {
  const port = await startHttpServerEarly();
  const id = db
    .insert(photos)
    .values({
      path: source,
      filename: "sample.mp4",
      folderId,
      mediaType: "video",
    })
    .returning()
    .get().id;
  const root = `http://127.0.0.1:${port}/video-stream?id=${id}`;
  expect((await fetch(root)).status).toBe(401);
  const url = `${root}&token=${getHttpServerAuthToken()}`;
  const bytes = fs.readFileSync(source);
  const head = await fetch(url, { method: "HEAD" });
  expect(head.headers.get("content-length")).toBe(String(bytes.length));
  expect(head.headers.get("accept-ranges")).toBe("bytes");
  const range = await fetch(url, { headers: { range: "bytes=8-15" } });
  expect(range.status).toBe(206);
  expect(range.headers.get("content-range")).toBe(`bytes 8-15/${bytes.length}`);
  expect(Buffer.from(await range.arrayBuffer())).toEqual(bytes.subarray(8, 16));
  expect(
    (await fetch(url, { headers: { range: "bytes=999999-" } })).status
  ).toBe(416);
  db.update(photos)
    .set({ deletedAt: Date.now() })
    .where(eq(photos.id, id))
    .run();
  expect((await fetch(url)).status).toBe(404);
});

it("serves a relocated cover offline and queues regeneration of invalid online covers", async () => {
  const port = await startHttpServerEarly();
  const {
    newPhotoIds: [id],
  } = await scanFolder(path.dirname(source));
  const directory = path.join(runtime.root, "video-covers");
  fs.mkdirSync(directory);
  const file = path.join(directory, `${id}-cover.webp`);
  await sharp({
    create: { width: 64, height: 128, channels: 3, background: "red" },
  })
    .webp()
    .toFile(file);
  const thumbnailPath = path.join(
    runtime.root,
    "old-location",
    `${id}-cover.webp`
  );
  db.update(photos)
    .set({
      sourceStatus: "offline",
      thumbnailPath,
      videoCoverVersion: 1,
      videoPreviewRevision: 0,
    })
    .where(eq(photos.id, id))
    .run();
  const cover = `http://127.0.0.1:${port}/video-cover?id=${id}`;
  const url = `${cover}&token=${getHttpServerAuthToken()}`;
  expect((await fetch(cover)).status).toBe(401);
  const response = await fetch(url);
  expect(response.headers.get("content-type")).toBe("image/webp");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(
    fs.readFileSync(file)
  );

  fs.writeFileSync(file, "invalid");
  expect((await fetch(url)).status).toBe(404);
  expect(db.select().from(photos).get()?.thumbnailPath).toBe(thumbnailPath);
  db.update(photos)
    .set({ sourceStatus: "available" })
    .where(eq(photos.id, id))
    .run();
  expect((await fetch(url)).status).toBe(404);
  await vi.waitFor(() =>
    expect(db.select().from(photos).get()).toMatchObject({
      thumbnailPath: null,
      videoPreviewRevision: null,
    })
  );
});

it("matches SQL eligibility for mixed selections, stale metadata and offline GIFs", async () => {
  const rows = db
    .insert(photos)
    .values([
      ...Array.from({ length: 10 }, (_, i) => ({
        filename: `${i}.jpg`,
        path: `${source}${i}.jpg`,
        folderId,
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        filename: `${i}.GiF`,
        path: `${source}${i}.GiF`,
        folderId,
        animationFrameCount: 4,
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        filename: `${i}.mp4`,
        path: `${source}${i}.mp4`,
        folderId,
        mediaType: "video" as const,
      })),
      { filename: "ok.gif", path: "ok.gif", animationFrameCount: 1 },
      {
        filename: "stale.gif",
        path: "stale.gif",
        animationFrameCount: 1,
        contentRevision: 2,
      },
      {
        filename: "offline.gif",
        path: "offline.gif",
        animationFrameCount: 1,
        sourceStatus: "offline",
      },
      {
        filename: "bad.gif",
        path: "bad.gif",
        animationFrameCount: 1,
        format: "png",
      },
    ])
    .returning()
    .all();
  const scope = await call(getPhotoActionScope, {
    ids: rows.slice(0, 18).map((x) => x.id),
  });
  expect(scope).toMatchObject({
    selectedCount: 18,
    gifCount: 5,
    animatedGifCount: 5,
    videoCount: 3,
  });
  expect(scope.imageIds).toHaveLength(15);
  expect(scope.cullIds).toHaveLength(10);
  for (const [capability, condition] of [
    ["culling", cullEligible],
    ["similar-detection", staticEligible],
  ] as const) {
    const eligible = db
      .select({ id: photos.id })
      .from(photos)
      .where(condition)
      .all()
      .map((p) => p.id);
    expect(eligible).toEqual(
      rows
        .filter((p) => supportsMediaCapability(p, capability))
        .map((p) => p.id)
    );
  }
});

it("counts only single GIFs with capture data in photography denominators", async () => {
  const [, blank, still, animated] = db
    .insert(photos)
    .values([
      { filename: "image.jpg", path: "image.jpg" },
      { filename: "blank.gif", path: "blank.gif", animationFrameCount: 1 },
      { filename: "shot.GIF", path: "shot.GIF", animationFrameCount: 1 },
      { filename: "movie.GIF", path: "movie.GIF", animationFrameCount: 3 },
      { filename: "clip.mp4", path: "clip.mp4", mediaType: "video" },
    ])
    .returning()
    .all();
  db.insert(exifData)
    .values([
      { photoId: blank.id, cameraModel: " " },
      { photoId: still.id, cameraModel: "Camera" },
      { photoId: animated.id, cameraModel: "Animated" },
    ])
    .run();
  expect(await call(getStats, { includeGeo: false })).toMatchObject({
    totalPhotos: 4,
    scope: { libraryTotal: 5, scopedPhotos: 4 },
    cameraStats: [{ model: "Camera", count: 1 }],
    distributionMetadata: {
      camera: { valid: 1, missing: 1 },
      lens: { valid: 0, missing: 2 },
    },
  });
});
