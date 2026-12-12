/** @vitest-environment node */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import sharp from "sharp";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { folders, photos } from "@/db/schema";
import { runColorMigration } from "@/services/color-migration";
// biome-ignore lint/performance/noNamespaceImport: the test spies on one real module export.
import * as heif from "@/services/heif-input";
import {
  getHttpServerAuthToken,
  startHttpServerEarly,
  stopHttpServer,
} from "@/services/http-server";
import { thumbnailSourceIdentity } from "@/services/thumbnail-identity";
import {
  clearThumbnailDiskCache,
  deletePhotoThumbnails,
  generateGalleryThumbnail,
  generateThumbnail,
  getThumbnailDir,
  initThumbnailer,
  stopThumbnailer,
} from "@/services/thumbnailer";
import { heifFixturePath } from "@/tests/helpers/heif-fixture";
import { TestRuntime } from "@/tests/helpers/test-runtime";
import { makePreviewNewerThanSource } from "@/tests/helpers/thumbnail-fixture";
import { invalidateFoldersCache } from "@/utils/folder-paths";

const state = vi.hoisted(() => ({ db: undefined as unknown, data: "" }));
vi.mock("@/db", () => ({ getDatabase: () => state.db }));
vi.mock("@/utils/data-path", () => ({ getDataPath: () => state.data }));
let runtime: TestRuntime;
let sqlite: Database.Database;
let port: number;
let original: string;
const previousSharpCache = sharp.cache();
function request(
  id: number,
  version?: string,
  etag?: string,
  edge = 512,
  selectAvailable = false,
  repair = false,
  browse = false
): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}> {
  const query = new URLSearchParams({
    id: String(id),
    edge: String(edge),
    token: getHttpServerAuthToken(),
  });
  if (version) {
    query.set("rv", version);
  }
  if (selectAvailable) {
    query.set("select", "1");
  }
  if (repair) {
    query.set("repair", "1");
  }
  if (browse) {
    query.set("browse", "1");
  }
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        host: "127.0.0.1",
        port,
        path: `/photo-thumbnail?${query}`,
        headers: etag ? { "if-none-match": etag } : {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          })
        );
      }
    );
    req.on("error", reject);
  });
}
async function damagePixels(file: string): Promise<void> {
  const bytes = await fs.promises.readFile(file);
  const chunk = bytes.indexOf(Buffer.from("VP8 "));
  expect(chunk).toBeGreaterThanOrEqual(0);
  bytes.fill(255, chunk + 18, chunk + 8 + bytes.readUInt32LE(chunk + 4));
  await fs.promises.writeFile(file, bytes);
  expect((await sharp(file).metadata()).width).toBeGreaterThan(0);
  await expect(sharp(file).raw().toBuffer()).rejects.toThrow();
}
beforeAll(async () => {
  sharp.cache(false);
  runtime = new TestRuntime("gallery-http");
  state.data = path.join(runtime.root, "data");
  const images = path.join(runtime.root, "indexed");
  fs.mkdirSync(images, { recursive: true });
  original = path.join(images, "one.jpg");
  await sharp({
    create: { width: 1100, height: 550, channels: 3, background: "#2179ac" },
  })
    .jpeg()
    .toFile(original);
  sqlite = new Database(":memory:");
  const db = drizzle(sqlite);
  migrate(db, { migrationsFolder: "drizzle" });
  state.db = db;
  db.insert(folders)
    .values({ id: 1, path: images, displayName: "indexed" })
    .run();
  db.insert(photos)
    .values([
      {
        id: 1,
        path: original,
        filename: "one.jpg",
        folderId: 1,
        width: 1100,
        height: 550,
      },
      {
        id: 2,
        path: path.join(images, "deleted.jpg"),
        filename: "deleted.jpg",
        folderId: 1,
        deletedAt: 1,
      },
      {
        id: 3,
        path: path.join(runtime.root, "explicit-missing.jpg"),
        filename: "explicit-missing.jpg",
      },
      {
        id: 4,
        path: path.join(images, "missing.jpg"),
        filename: "missing.jpg",
        folderId: 1,
      },
    ])
    .run();
  invalidateFoldersCache();
  initThumbnailer();
  port = await startHttpServerEarly();
});
afterEach(async () => {
  vi.restoreAllMocks();
  // Each HTTP scenario owns its cache; none relies on a preceding request.
  await deletePhotoThumbnails(original);
});
afterAll(async () => {
  await stopHttpServer();
  await stopThumbnailer();
  invalidateFoldersCache();
  sqlite?.close();
  runtime?.cleanup();
  sharp.cache({
    memory: previousSharpCache.memory.max,
    files: previousSharpCache.files.max,
    items: previousSharpCache.items.max,
  });
});
describe("ID thumbnail HTTP lifecycle", () => {
  it("allows the 4096 tier only for browsing and retains HEIC previews across cache restart", async () => {
    const db = drizzle(sqlite);
    const source = path.join(path.dirname(original), "browse.heic");
    fs.copyFileSync(heifFixturePath, source);
    db.insert(photos)
      .values({
        id: 42,
        folderId: 1,
        path: source,
        filename: "browse.heic",
        width: 1280,
        height: 854,
      })
      .run();
    const decode = vi.spyOn(heif, "decodeHeifDisplay");
    try {
      expect((await request(42, undefined, undefined, 4096)).status).toBe(400);
      const [first, second] = await Promise.all([
        request(42, undefined, undefined, 4096, false, false, true),
        request(42, undefined, undefined, 4096, false, false, true),
      ]);
      expect(first.status).toBe(200);
      expect(second.body).toEqual(first.body);
      expect(await sharp(first.body).metadata()).toMatchObject({
        format: "webp",
        width: 1280,
        height: 854,
      });
      expect(decode).toHaveBeenCalledTimes(1);
      await stopThumbnailer();
      initThumbnailer();
      expect(
        (await request(42, undefined, undefined, 4096, false, false, true)).body
      ).toEqual(first.body);
      expect(decode).toHaveBeenCalledTimes(1);
      const replacement = await sharp({
        create: { width: 1280, height: 854, channels: 3, background: "red" },
      })
        .jpeg()
        .toBuffer();
      fs.writeFileSync(source, replacement);
      const changed = await request(
        42,
        undefined,
        undefined,
        4096,
        false,
        false,
        true
      );
      expect(changed.status).toBe(200);
      expect(changed.headers.etag).not.toBe(first.headers.etag);
      expect(changed.body).not.toEqual(first.body);
    } finally {
      db.delete(photos).where(eq(photos.id, 42)).run();
      await deletePhotoThumbnails(source);
      heif.stopHeifDecoder();
    }
  });

  it("reads current deletion state and the active database on every request", async () => {
    const db = drizzle(sqlite);
    const alternateSqlite = new Database(":memory:");
    const alternateDb = drizzle(alternateSqlite);
    try {
      migrate(alternateDb, { migrationsFolder: "drizzle" });
      alternateDb
        .insert(photos)
        .values({
          id: 1,
          path: original,
          filename: "one.jpg",
          deletedAt: 1,
        })
        .run();
      expect((await request(1)).status).toBe(200);
      db.update(photos).set({ deletedAt: 1 }).where(eq(photos.id, 1)).run();
      expect((await request(1)).status).toBe(404);
      db.update(photos).set({ deletedAt: null }).where(eq(photos.id, 1)).run();
      expect((await request(1)).status).toBe(200);

      const previousDb = state.db;
      try {
        state.db = alternateDb;
        expect((await request(1)).status).toBe(404);
      } finally {
        state.db = previousDb;
      }
      expect((await request(1)).status).toBe(200);
    } finally {
      db.update(photos).set({ deletedAt: null }).where(eq(photos.id, 1)).run();
      alternateSqlite.close();
    }
  });
  it("serves offline cached pixels and releases them after palette backfill", async () => {
    const preview = await generateThumbnail(original, "md");
    const db = drizzle(sqlite);
    db.update(photos)
      .set({ sourceStatus: "offline", thumbnailPath: preview.thumbnailPath })
      .where(eq(photos.id, 1))
      .run();
    sharp.cache({ files: 20 });
    try {
      const response = await request(1);
      expect(response.status).toBe(200);
      expect(response.headers["cache-control"]).toBe("private, no-cache");
      expect((await sharp(response.body).metadata()).width).toBeGreaterThan(0);
      await expect(runColorMigration()).resolves.toEqual({
        processed: 1,
        total: 1,
        complete: true,
      });
      expect(
        db
          .select({ colors: photos.dominantColors })
          .from(photos)
          .where(eq(photos.id, 1))
          .get()?.colors
      ).toBeTruthy();
      db.update(photos)
        .set({ contentRevision: 1 })
        .where(eq(photos.id, 1))
        .run();
      expect((await request(1)).status).toBe(404);
      db.update(photos)
        .set({ contentRevision: 0 })
        .where(eq(photos.id, 1))
        .run();
      expect((await clearThumbnailDiskCache()).fileCount).toBeGreaterThan(0);
      expect((await request(1)).status).toBe(404);
    } finally {
      sharp.cache(false);
      db.update(photos)
        .set({
          sourceStatus: "unverified",
          contentRevision: 0,
          dominantColors: null,
          colorBucket: null,
        })
        .where(eq(photos.id, 1))
        .run();
    }
  });
  it("selects an adequate preview without a second HTTP request, then prefers a prepared exact tier", async () => {
    const preview = await generateThumbnail(original, "md");
    await makePreviewNewerThanSource(original, preview.thumbnailPath);
    const selected = await request(1, undefined, undefined, 256, true);
    expect(selected.status).toBe(200);
    expect((await sharp(selected.body).metadata()).width).toBe(1024);
    expect(selected.headers["cache-control"]).toBe(
      "private, max-age=1, must-revalidate"
    );
    expect((await request(2, undefined, undefined, 256, true)).status).toBe(
      404
    );
    expect((await request(3, undefined, undefined, 256, true)).status).toBe(
      404
    );
    await request(1, undefined, undefined, 256);
    const exact = await request(1, undefined, undefined, 256, true);
    expect((await sharp(exact.body).metadata()).width).toBe(256);
    const identity = thumbnailSourceIdentity(fs.statSync(original));
    expect(
      (await request(1, identity, undefined, 256, true)).headers[
        "cache-control"
      ]
    ).toBe("private, max-age=1, must-revalidate");
  });
  it("serves the physical small edge and validates an unchanged response", async () => {
    const preview = await generateThumbnail(original, "md");
    await makePreviewNewerThanSource(original, preview.thumbnailPath);
    const first = await request(
      1,
      thumbnailSourceIdentity(fs.statSync(original)),
      undefined,
      256
    );
    expect((await sharp(first.body).metadata()).width).toBe(256);
    expect(first.headers.etag).not.toContain(
      path.basename(preview.thumbnailPath)
    );
    expect((await request(1, undefined, first.headers.etag, 256)).status).toBe(
      304
    );
  });
  it("generates a missing thumbnail and authorizes the photo scope", async () => {
    const result = await request(1);
    expect(result.status).toBe(200);
    expect((await sharp(result.body).metadata()).width).toBe(512);
    expect(result.headers["cache-control"]).toBe("private, no-cache");
    expect((await request(2)).status).toBe(404);
    expect((await request(3)).status).toBe(404);
    expect((await request(4)).status).toBe(404);
    expect((await request(999)).status).toBe(404);
  });
  it("grants immutable caching only to the current source identity", async () => {
    const identity = thumbnailSourceIdentity(fs.statSync(original));
    expect((await request(1, identity)).headers["cache-control"]).toContain(
      "immutable"
    );
    expect((await request(1, "old-source")).headers["cache-control"]).toBe(
      "private, no-cache"
    );
  });
  it("recovers a corrupt cached variant", async () => {
    await generateGalleryThumbnail(original, 512);
    const file = fs
      .readdirSync(getThumbnailDir())
      .find((name) => name.startsWith("g-") && name.endsWith("-512.webp"));
    if (!file) {
      throw new Error("No generated variant to corrupt");
    }
    await fs.promises.writeFile(path.join(getThumbnailDir(), file), "corrupt");
    const result = await request(1);
    expect(result.status).toBe(200);
    expect((await sharp(result.body).metadata()).width).toBe(512);
  });
  it.each([
    false,
    true,
  ])("repairs pixel-damaged exact variants and keeps authorization checks (same timestamps: %s)", async (sameTimestamps) => {
    const variant = await generateGalleryThumbnail(original, 256);
    await damagePixels(variant.thumbnailPath);
    if (sameTimestamps) {
      const damagedStat = await fs.promises.stat(variant.thumbnailPath);
      const readStat = fs.promises.stat;
      vi.spyOn(fs.promises, "stat").mockImplementation(async (...args) => {
        const stat = await readStat(...args);
        if (String(args[0]) === variant.thumbnailPath) {
          Object.assign(stat, {
            mtimeMs: damagedStat.mtimeMs,
            ctimeMs: damagedStat.ctimeMs,
          });
        }
        return stat;
      });
    }
    const identity = thumbnailSourceIdentity(fs.statSync(original));
    const damaged = await request(1, identity, undefined, 256);
    await expect(sharp(damaged.body).raw().toBuffer()).rejects.toThrow();
    const repaired = await request(
      1,
      identity,
      damaged.headers.etag,
      256,
      false,
      true
    );
    expect(repaired.status).toBe(200);
    expect(repaired.headers["cache-control"]).toBe("private, no-cache");
    expect(repaired.headers.etag).not.toBe(damaged.headers.etag);
    await expect(sharp(repaired.body).raw().toBuffer()).resolves.toBeInstanceOf(
      Buffer
    );
    expect(
      (await request(2, undefined, undefined, 256, false, true)).status
    ).toBe(404);
    expect(
      (await request(3, undefined, undefined, 256, false, true)).status
    ).toBe(404);
  });
  it("returns repair bytes even when the client sends the previous repair ETag", async () => {
    const first = await request(1, undefined, undefined, 256, false, true);
    const next = await request(
      1,
      undefined,
      first.headers.etag,
      256,
      false,
      true
    );
    expect(next.status).toBe(200);
    expect(next.headers["cache-control"]).toBe("private, no-cache");
    expect(next.headers.etag).toBe(first.headers.etag);
    await expect(sharp(next.body).raw().toBuffer()).resolves.toBeInstanceOf(
      Buffer
    );
    expect(next.body.equals(first.body)).toBe(true);
  });
  it("repairs a pixel-damaged legacy preview even when it exactly matches the requested edge", async () => {
    const file = path.join(path.dirname(original), "repair-exact.jpg");
    await sharp({
      create: { width: 512, height: 256, channels: 3, background: "#2179ac" },
    })
      .jpeg()
      .toFile(file);
    drizzle(sqlite)
      .insert(photos)
      .values({
        id: 6,
        path: file,
        filename: "repair-exact.jpg",
        folderId: 1,
        width: 512,
        height: 256,
      })
      .run();
    const preview = await generateThumbnail(file, "md");
    await damagePixels(preview.thumbnailPath);
    await makePreviewNewerThanSource(file, preview.thumbnailPath);
    const selected = await request(6, undefined, undefined, 512, true);
    await expect(sharp(selected.body).raw().toBuffer()).rejects.toThrow();
    const repaired = await request(
      6,
      undefined,
      selected.headers.etag,
      512,
      false,
      true
    );
    expect(repaired.status).toBe(200);
    expect((await sharp(repaired.body).metadata()).width).toBe(512);
    await expect(sharp(repaired.body).raw().toBuffer()).resolves.toBeInstanceOf(
      Buffer
    );
    const next = await request(6, undefined, undefined, 512, true);
    expect(next.body.equals(repaired.body)).toBe(true);
  });
  it("serves changed sources under a new ETag without freezing the old URL", async () => {
    const identity = thumbnailSourceIdentity(fs.statSync(original));
    const previous = await request(1, identity);
    await sharp({
      create: { width: 1100, height: 550, channels: 3, background: "#b68229" },
    })
      .jpeg()
      .toFile(original);
    const changed = await request(1, identity);
    expect(changed.status).toBe(200);
    expect(changed.headers.etag).not.toBe(previous.headers.etag);
    expect(changed.headers["cache-control"]).toBe("private, no-cache");
    expect(changed.body.equals(previous.body)).toBe(false);
  });
  it("changes the cache path and ETag when the source is replaced at the same path", async () => {
    const file = path.join(path.dirname(original), "exact.jpg");
    const writeSource = async (background: string) =>
      sharp({ create: { width: 512, height: 256, channels: 3, background } })
        .jpeg()
        .toFile(file);
    await writeSource("#2179ac");
    // Both JPEGs can have identical sizes and land in one filesystem clock tick.
    // Make the first revision unambiguous before generating its real preview.
    await fs.promises.utimes(file, new Date(0), new Date(0));
    drizzle(sqlite)
      .insert(photos)
      .values({
        id: 5,
        path: file,
        filename: "exact.jpg",
        folderId: 1,
        width: 512,
        height: 256,
      })
      .run();
    const identity = thumbnailSourceIdentity(fs.statSync(file));
    const preview = await generateThumbnail(file, "md");
    await makePreviewNewerThanSource(file, preview.thumbnailPath);
    const first = await request(5, identity);
    expect(first.headers.etag).toContain(path.basename(preview.thumbnailPath));
    expect((await request(5, identity, first.headers.etag)).status).toBe(304);
    await writeSource("#b68229");
    expect(thumbnailSourceIdentity(fs.statSync(file))).not.toBe(identity);
    await deletePhotoThumbnails(file);
    const rebuilt = await generateThumbnail(file, "md");
    expect(rebuilt.thumbnailPath).not.toBe(preview.thumbnailPath);
    await makePreviewNewerThanSource(file, rebuilt.thumbnailPath);
    const next = await request(5, identity, first.headers.etag);
    expect(next.status).toBe(200);
    expect(next.headers.etag).not.toBe(first.headers.etag);
    expect(next.body.equals(first.body)).toBe(false);
  });
});
