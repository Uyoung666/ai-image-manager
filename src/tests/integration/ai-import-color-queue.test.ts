/** @vitest-environment node */
import fs from "node:fs/promises";
import path from "node:path";
import { type Connection, connect, type Table } from "@lancedb/lancedb";
import { Field, FixedSizeList, Float32, Int32, Schema } from "apache-arrow";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import sharp from "sharp";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { libraryRefreshJobs, photos } from "@/db/schema";
import { setColorTable } from "@/services/ai/state";
import {
  upsertColorVector,
  withVectorDbOperation,
} from "@/services/ai/vector-db";
import { scanFolder, stopScanning } from "@/services/indexer";
import {
  startLibraryContentRefresh,
  stopLibraryContentRefresh,
} from "@/services/library-content-refresh";
import { TestRuntime } from "@/tests/helpers/test-runtime";

const state = vi.hoisted(() => ({ db: undefined as unknown, dataPath: "" }));
vi.mock("@/db", () => ({ getDatabase: () => state.db }));
vi.mock("electron", () => ({
  app: {
    getPath: () => state.dataPath,
    getAppPath: () => process.cwd(),
    isPackaged: false,
  },
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock("@/utils/data-path", () => ({ getDataPath: () => state.dataPath }));
vi.mock("@/services/thumbnailer", () => ({
  getThumbnailSize: () => 320,
  generateThumbnail: (file: string) => ({
    thumbnailPath: file,
    width: 32,
    height: 32,
  }),
  deletePhotoThumbnails: vi.fn(),
  deleteDuelPreview: vi.fn(),
}));
vi.mock("@/services/ai-embedder", () => ({
  deletePhotoVectors: vi.fn().mockResolvedValue(undefined),
  deleteColorVectors: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/services/dedup-service", () => ({
  checkNewPhotoDuplicates: vi.fn(),
}));
vi.mock("@/services/import-queue", () => ({ isImportQueueBusy: () => false }));
vi.mock("@/services/library-change", () => ({ notifyLibraryChange: vi.fn() }));
vi.mock("@/services/perceptual-hash", () => ({ computePHash: () => null }));
vi.mock("exifr", () => ({
  default: { parse: async () => ({ Make: "test" }) },
}));

let runtime: TestRuntime;
let sqlite: Database.Database;
let db: ReturnType<typeof drizzle>;
let connection: Connection;
let colors: Table;
let folder: string;

beforeEach(async () => {
  runtime = new TestRuntime("ai-import-color");
  state.dataPath = runtime.root;
  folder = path.join(runtime.root, "photos");
  await fs.mkdir(folder);
  sqlite = new Database(":memory:");
  db = drizzle(sqlite);
  migrate(db, { migrationsFolder: "drizzle" });
  state.db = db;
  connection = await connect(path.join(runtime.root, "lance"));
  colors = await connection.createEmptyTable(
    "color_embeddings",
    new Schema([
      new Field("photo_id", new Int32()),
      new Field(
        "vector",
        new FixedSizeList(3, new Field("item", new Float32()))
      ),
      new Field("content_revision", new Int32()),
    ])
  );
  setColorTable(colors);
});

afterEach(async () => {
  stopScanning();
  await stopLibraryContentRefresh();
  await withVectorDbOperation(() => setColorTable(null));
  vi.restoreAllMocks();
  colors.close();
  connection.close();
  sqlite.close();
  // libvips caches the last thumbnail file handles on Windows.
  const cache = sharp.cache();
  sharp.cache(false);
  sharp.cache({
    files: cache.files.max,
    items: cache.items.max,
    memory: cache.memory.max,
  });
  expect(runtime.cleanup().status).toBe("deleted");
});

async function seed(count: number) {
  const photo = await sharp({
    create: { width: 32, height: 32, channels: 3, background: "#0569ba" },
  })
    .jpeg()
    .toBuffer();
  for (let i = 0; i < count; i++) {
    await fs.writeFile(path.join(folder, `photo-${i}.jpg`), photo);
  }
}

it("only queues failed color writes for current photos and keeps the import successful", async () => {
  await seed(4);
  vi.spyOn(colors, "add").mockImplementationOnce(() => {
    sqlite.exec(
      "UPDATE photos SET analysis_generation=1 WHERE id=2; UPDATE photos SET content_revision=1 WHERE id=3; UPDATE photos SET deleted_at=1 WHERE id=4"
    );
    return Promise.reject(new Error("injected write failure"));
  });
  const result = await scanFolder(folder);
  expect(result.failed).toBe(0);
  expect(result.newPhotoIds).toHaveLength(4);
  expect(db.select().from(libraryRefreshJobs).all()).toMatchObject([
    { photoId: 1, phase: "color", attempts: 0, contentRevision: 0 },
  ]);
  expect(db.select().from(photos).get()?.colorRevision).toBe(-1);
});

it("stops a color write cancelled during deletion before adding new rows", async () => {
  await seed(3);
  const remove = colors.delete.bind(colors);
  vi.spyOn(colors, "delete").mockImplementationOnce((filter) => {
    stopScanning();
    return remove(filter);
  });
  const add = vi.spyOn(colors, "add");
  const result = await scanFolder(folder);
  expect(result.cancelled).toBe(true);
  expect(add).not.toHaveBeenCalled();
  expect(await colors.countRows()).toBe(0);
});

it("does not replay import retries when startup backfill has already written the color", async () => {
  await seed(1);
  setColorTable(null);
  await scanFolder(folder);
  expect(db.select().from(libraryRefreshJobs).all()).toHaveLength(1);
  setColorTable(colors);
  await upsertColorVector(1, 5, 105, 186);
  const add = vi.spyOn(colors, "add");
  startLibraryContentRefresh();
  await vi.waitFor(() =>
    expect(db.select().from(libraryRefreshJobs).all()).toHaveLength(0)
  );
  await stopLibraryContentRefresh();
  expect(add).not.toHaveBeenCalled();
  expect(await colors.countRows()).toBe(1);
});

it("recovers a missing import color after restart without reprocessing completed photos", async () => {
  await seed(3);
  const result = await scanFolder(folder);
  expect(result.newPhotoIds).toHaveLength(3);
  await colors.delete("photo_id = 1");
  sqlite.exec("UPDATE photos SET color_revision=-1 WHERE id=1");
  const add = vi.spyOn(colors, "add");
  startLibraryContentRefresh();
  await vi.waitFor(() => {
    const rows = db
      .select({ color: photos.colorRevision, error: photos.refreshError })
      .from(photos)
      .all();
    expect(rows).toEqual(
      Array.from({ length: 3 }, () => ({ color: 0, error: null }))
    );
  });
  await stopLibraryContentRefresh();
  expect(await colors.countRows()).toBe(3);
  expect(add).toHaveBeenCalledOnce();
  expect(add.mock.calls[0][0]).toMatchObject([{ photo_id: 1 }]);
  expect(db.select().from(libraryRefreshJobs).all()).toHaveLength(0);
});

it("batches only the committed rows after a failed multi-row SQLite insert", async () => {
  await seed(5);
  sqlite.exec(
    "CREATE TRIGGER reject_one BEFORE INSERT ON photos WHEN NEW.filename='photo-2.jpg' BEGIN SELECT RAISE(ABORT,'fixture conflict'); END"
  );
  const add = vi.spyOn(colors, "add");
  const result = await scanFolder(folder);
  expect(result.failed).toBe(1);
  expect(result.newPhotoIds).toHaveLength(4);
  expect(add).toHaveBeenCalledOnce();
  expect(await colors.countRows()).toBe(4);
});

it("limits a 1000-photo scan to one outstanding color write so AI persistence can proceed", async () => {
  const count = 1000;
  await seed(count);
  const embeddings = await connection.createTable("embeddings", [
    { photo_id: 0, vector: [0, 1] },
  ]);
  const add = vi.spyOn(colors, "add");
  const remove = colors.delete.bind(colors);
  let release: () => void = () => undefined;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const deletes = vi
    .spyOn(colors, "delete")
    .mockImplementationOnce(async (filter) => {
      await blocked;
      return remove(filter);
    });
  const start = performance.now();
  const scan = scanFolder(folder);
  try {
    await vi.waitFor(
      () => {
        expect(deletes).toHaveBeenCalled();
        expect(
          db.select({ id: photos.id }).from(photos).all().length
        ).toBeGreaterThanOrEqual(100);
      },
      { timeout: 15_000 }
    );
    const queuedAt = performance.now();
    const write = withVectorDbOperation(async () => {
      const waitMs = performance.now() - queuedAt;
      const ahead = add.mock.calls.length;
      await embeddings.add([{ photo_id: 1, vector: [1, 0] }]);
      return { ahead, waitMs };
    });
    release();
    const { ahead, waitMs } = await write;
    const result = await scan;
    await withVectorDbOperation(() => undefined);
    console.log("Import contention", {
      count,
      ahead,
      waitMs: Math.round(waitMs),
      writes: add.mock.calls.length,
      totalMs: Math.round(performance.now() - start),
    });
    expect(result.newPhotoIds).toHaveLength(count);
    expect(await colors.countRows()).toBe(count);
    expect(await embeddings.countRows()).toBe(2);
    expect(ahead).toBe(1);
    expect(add).toHaveBeenCalledTimes(20);
    expect(deletes).toHaveBeenCalledTimes(20);
  } finally {
    release();
    await scan;
    embeddings.close();
  }
});
