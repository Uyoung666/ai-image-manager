/** @vitest-environment node */
import fs from "node:fs/promises";
import path from "node:path";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { app } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appSettings, photos } from "@/db/schema";
import {
  embedAllPhotos,
  ignoreActiveEmbeddingFailure,
} from "@/services/ai/embedder";
import { resetEmbeddingRefreshRetry } from "@/services/ai/embedding-refresh-retries";
import {
  addPendingAutoTagPhotoIds,
  currentProgress,
  drainPendingAutoTagPhotoIds,
  setActiveEmbeddingRuntime,
  setAiControlState,
  setLocalModelPath,
  setPhotoTable,
} from "@/services/ai/state";
import { batchSuggestTags } from "@/services/ai/tag-suggester";
import { deletePhotoVectors } from "@/services/ai/vector-db";
import { recordAiFailure } from "@/services/ai-failure-diagnostics";
import {
  EmbeddingProviderError,
  type embedWithPool,
  initWorkerPool,
} from "@/services/embed-worker-pool";
import { TestRuntime } from "@/tests/helpers/test-runtime";

const fixture = vi.hoisted(() => ({
  db: undefined as unknown,
  embed: vi.fn<typeof embedWithPool>(),
  gpuEnabled: false,
  mergeExecute: vi.fn().mockResolvedValue(undefined),
  table: {
    add: vi.fn().mockResolvedValue(undefined),
    countRows: vi.fn().mockResolvedValue(0),
    delete: vi.fn().mockResolvedValue(undefined),
    mergeInsert: vi.fn(),
    query: vi.fn(),
  },
}));

vi.mock("@/db", () => ({ getDatabase: () => fixture.db }));
vi.mock("@/ipc/photos/handlers/stats", () => ({
  invalidateStatsCache: vi.fn(),
}));
vi.mock("@/services/ai-failure-diagnostics", () => ({
  recordAiFailure: vi.fn(),
}));
vi.mock("@/services/ai/model-loader", () => ({
  ensureLocalModel: async () => "mock-model",
}));
vi.mock("@/services/ai/tag-suggester", () => ({
  batchSuggestTags: vi.fn().mockResolvedValue({ tagged: 0 }),
  invalidateTagImageVectors: vi.fn(),
}));
vi.mock("@/services/ai/vector-db", () => ({
  buildPhotoIdFilter: () => "mock vector filter",
  deletePhotoVectors: vi.fn().mockResolvedValue(undefined),
  ensureVectorIndex: vi.fn().mockResolvedValue(true),
  initVectorDB: vi.fn().mockResolvedValue(undefined),
  persistActiveVectorFingerprint: vi.fn().mockResolvedValue(undefined),
  withVectorDbOperation: <T>(operation: () => Promise<T>) => operation(),
}));
vi.mock("@/services/embed-worker-pool", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/embed-worker-pool")>()),
  embedWithPool: fixture.embed,
  getPoolInitProgress: () => 100,
  initWorkerPool: vi.fn().mockResolvedValue(undefined),
  shutdownPool: vi.fn(),
}));
vi.mock("@/services/library-change", () => ({ notifyLibraryChange: vi.fn() }));
vi.mock("@/services/search-revision", () => ({
  invalidateVectorSearch: vi.fn(),
}));
vi.mock("@/services/settings-manager", () => ({
  getSetting: (key: string) =>
    key === "gpu.enabled" && fixture.gpuEnabled ? "true" : null,
}));

let sqlite: Database.Database;
let db: ReturnType<typeof drizzle>;
let runtime: TestRuntime;

beforeEach(async () => {
  vi.clearAllMocks();
  fixture.embed.mockReset();
  fixture.gpuEnabled = false;
  setAiControlState("idle");
  setPhotoTable(
    fixture.table as unknown as Parameters<typeof setPhotoTable>[0]
  );
  runtime = new TestRuntime("ai-embedding-refresh-outcome");
  sqlite = new Database(":memory:");
  db = drizzle(sqlite);
  migrate(db, { migrationsFolder: "drizzle" });
  fixture.db = db;
  const rows = await Promise.all(
    [1, 2, 3, 4].map(async (id) => {
      const filename = `${id}.jpg`;
      const source = path.join(runtime.root, filename);
      await fs.writeFile(source, "simulated worker input");
      return { id, path: source, filename };
    })
  );
  db.insert(photos).values(rows).run();
});

afterEach(() => {
  vi.restoreAllMocks();
  drainPendingAutoTagPhotoIds();
  setPhotoTable(null);
  setLocalModelPath(null);
  sqlite.close();
  runtime.cleanup();
});

function photo(id: number) {
  return db.select().from(photos).where(eq(photos.id, id)).get();
}

function reportBatch(
  results: Awaited<ReturnType<typeof embedWithPool>>,
  duringRun?: () => void
) {
  fixture.embed.mockImplementationOnce(
    async (inputs, _progress, _stop, persist) => {
      duringRun?.();
      await persist?.(results, inputs);
      return results;
    }
  );
}

it("rolls back a partial DirectML batch before one complete CPU retry", async () => {
  vi.spyOn(app, "getPath").mockReturnValue(runtime.root);
  fixture.gpuEnabled = true;
  fixture.embed.mockImplementationOnce(
    async (inputs, _progress, _stop, persist) => {
      await persist?.([{ id: 1, vector: [1, 0] }], inputs.slice(0, 1));
      expect(photo(1)?.isAiProcessed).toBe(true);
      throw new EmbeddingProviderError(
        "DirectML worker 1 exited during embedding"
      );
    }
  );
  const ids = [1, 2, 3, 4];
  reportBatch(
    ids.map((id) => ({ id, vector: [0, 1] })),
    () => {
      expect(deletePhotoVectors).toHaveBeenCalledExactlyOnceWith([1]);
      expect(photo(1)?.isAiProcessed).toBe(false);
    }
  );
  const onCompleted = vi.fn();
  await expect(embedAllPhotos(undefined, { onCompleted })).resolves.toBe(4);
  expect(vi.mocked(initWorkerPool).mock.calls.map((call) => call[1])).toEqual([
    true,
    false,
  ]);
  expect(fixture.embed).toHaveBeenCalledTimes(2);
  expect(batchSuggestTags).toHaveBeenCalledExactlyOnceWith(
    ids,
    expect.any(Function)
  );
  expect(onCompleted).toHaveBeenCalledOnce();
  expect(currentProgress).toMatchObject({
    phase: "complete",
    processed: 4,
    total: 4,
  });
  expect(ids.every((id) => photo(id)?.isAiProcessed)).toBe(true);
  fixture.table.countRows.mockResolvedValueOnce(4);
  await embedAllPhotos();
  expect(fixture.embed).toHaveBeenCalledTimes(2);
});

it("replaces a legacy GIF vector without deleting the previous search row", async () => {
  const animated = photo(1);
  if (!animated) {
    throw new Error("Missing GIF fixture");
  }
  const gifPath = path.join(runtime.root, "animated.gif");
  await fs.rename(animated.path, gifPath);
  db.update(photos).set({ isAiProcessed: true }).run();
  db.update(photos)
    .set({
      path: gifPath,
      filename: "animated.gif",
      format: "gif",
      animationFrameCount: 3,
    })
    .where(eq(photos.id, 1))
    .run();
  fixture.table.countRows.mockResolvedValueOnce(4);
  const merge = {
    whenMatchedUpdateAll: () => merge,
    whenNotMatchedInsertAll: () => merge,
    execute: fixture.mergeExecute,
  };
  fixture.table.mergeInsert
    .mockReturnValueOnce(merge)
    .mockReturnValueOnce(merge);
  fixture.mergeExecute.mockRejectedValueOnce(
    new Error("Transient Lance write failure")
  );
  reportBatch([{ id: 1, vector: [1, 0] }]);
  await expect(embedAllPhotos()).resolves.toBe(1);
  expect(fixture.table.delete).not.toHaveBeenCalled();
  expect(fixture.mergeExecute).toHaveBeenCalledTimes(2);
  expect(batchSuggestTags).toHaveBeenCalledWith([1], undefined, "refresh");
  expect(photo(1)).toMatchObject({
    animationIndexVersion: 1,
    isAiProcessed: true,
  });
});

const decodeFailure = {
  id: 1,
  error: "decode",
  errorCode: "IMAGE_DECODE_FAILED",
};
const inferenceFailure = {
  id: 2,
  error: "inference",
  errorCode: "IMAGE_INFERENCE_FAILED",
};

it("defers a moved source without reporting its old path as a corrupt image", async () => {
  const source = path.join(runtime.root, "1.jpg");
  await fs.rename(source, path.join(runtime.root, "moved.jpg"));
  reportBatch([decodeFailure]);
  const onSourceChanged = vi.fn();
  const onCompleted = vi.fn();
  await embedAllPhotos(undefined, {
    excludePhotoIds: new Set([2, 3, 4]),
    onSourceChanged,
    onCompleted,
  });
  expect(onSourceChanged).toHaveBeenCalledExactlyOnceWith(1, 0);
  expect(onCompleted).toHaveBeenCalledOnce();
  expect(photo(1)).toMatchObject(resetEmbeddingRefreshRetry);
  expect(currentProgress.phase).toBe("idle");
  expect(currentProgress.failureSummary).toBeUndefined();
  expect(recordAiFailure).not.toHaveBeenCalled();
});

it("still reports and backs off a genuine failure alongside a moved source", async () => {
  await fs.rename(
    path.join(runtime.root, "1.jpg"),
    path.join(runtime.root, "moved.jpg")
  );
  reportBatch([decodeFailure, inferenceFailure]);
  await embedAllPhotos(undefined, { excludePhotoIds: new Set([3, 4]) });
  expect(photo(1)).toMatchObject(resetEmbeddingRefreshRetry);
  expect(photo(2)?.embeddingRefreshAttempts).toBe(1);
  expect(currentProgress.failureSummary).toMatchObject({
    failed: 1,
    inferenceFailed: 1,
  });
  expect(recordAiFailure).toHaveBeenCalledOnce();
});

it("records typed photo failures without spending the budget on pool or model errors", async () => {
  vi.spyOn(Date, "now").mockReturnValue(10_000);
  reportBatch([
    decodeFailure,
    inferenceFailure,
    { id: 3, error: "model unavailable", errorCode: "MODEL_NOT_INITIALIZED" },
    { id: 4, error: "worker disconnected" },
  ]);
  const onCompleted = vi.fn();
  await expect(embedAllPhotos(undefined, { onCompleted })).resolves.toBe(0);
  for (const id of [1, 2]) {
    expect(photo(id)).toMatchObject({
      embeddingRefreshAttempts: 1,
      embeddingRefreshFileRevision: 0,
      embeddingRefreshRetryAt: 12_000,
      isAiProcessed: false,
    });
  }
  for (const id of [3, 4]) {
    expect(photo(id)).toMatchObject(resetEmbeddingRefreshRetry);
  }
  expect(onCompleted).toHaveBeenCalledExactlyOnceWith(12_000);
});

it("does not refill the failure budget when a same-version retry overtakes the active run", async () => {
  reportBatch([decodeFailure, inferenceFailure], () => {
    db.update(photos)
      .set(resetEmbeddingRefreshRetry)
      .where(eq(photos.id, 1))
      .run();
    ignoreActiveEmbeddingFailure(1);
  });
  await embedAllPhotos();
  expect(photo(1)).toMatchObject(resetEmbeddingRefreshRetry);
  expect(photo(2)?.embeddingRefreshAttempts).toBe(1);

  reportBatch([decodeFailure]);
  await embedAllPhotos();
  expect(photo(1)?.embeddingRefreshAttempts).toBe(1);
});

it("does not spend a failure attempt when the run pauses before settling", async () => {
  reportBatch([decodeFailure], () => setAiControlState("pausing"));
  await embedAllPhotos();
  expect(photo(1)).toMatchObject(resetEmbeddingRefreshRetry);
});

it("discards superseded results without marking the run as a global failure", async () => {
  reportBatch([{ id: 1, vector: [1, 0] }], () => {
    db.update(photos).set({ fileRevision: 1 }).where(eq(photos.id, 1)).run();
  });
  const onCompleted = vi.fn();
  await expect(
    embedAllPhotos(undefined, {
      excludePhotoIds: new Set([2, 3, 4]),
      onCompleted,
    })
  ).resolves.toBe(0);
  expect(photo(1)?.isAiProcessed).toBe(false);
  expect(fixture.table.add).not.toHaveBeenCalled();
  expect(onCompleted).toHaveBeenCalledOnce();
  expect(currentProgress.phase).toBe("idle");
});

it("clears a previous failure when the current content vector is committed", async () => {
  db.update(photos)
    .set({
      contentRevision: 5,
      fileRevision: 7,
      metadataRevision: 5,
      embeddingRefreshAttempts: 4,
      embeddingRefreshFileRevision: 7,
    })
    .where(eq(photos.id, 1))
    .run();
  reportBatch([{ id: 1, vector: [1, 0] }]);
  await expect(
    embedAllPhotos(undefined, { excludePhotoIds: new Set([2, 3, 4]) })
  ).resolves.toBe(1);
  expect(fixture.table.add).toHaveBeenCalledWith([
    expect.objectContaining({ photo_id: 1, content_revision: 5 }),
  ]);
  expect(photo(1)).toMatchObject({
    ...resetEmbeddingRefreshRetry,
    embeddingRevision: 5,
    isAiProcessed: true,
  });
});

it("preserves completed photos after a transient Lance read error", async () => {
  db.update(photos).set({ isAiProcessed: true }).run();
  fixture.table.countRows.mockRejectedValueOnce(new Error("EBUSY"));
  await expect(embedAllPhotos()).rejects.toThrow("EBUSY");
  expect(
    db
      .select()
      .from(photos)
      .all()
      .every((p) => p.isAiProcessed)
  ).toBe(true);
  expect(fixture.embed).not.toHaveBeenCalled();
});

it("recovers only the interrupted rows whose files and analysis generations still match", async () => {
  setActiveEmbeddingRuntime({
    adapterId: "test",
    calibrationStatus: "official",
    dimensions: 2,
    displayName: "test",
    fingerprint: "test",
    modelId: "test",
    revision: "1",
    thresholdProfileId: "test",
    vectorCompatibility: "matching",
  });
  const rows = [1, 2, 3, 4].map((id) => ({ id, vector: [1, 0] }));
  const stored: Array<{
    photo_id: number;
    created_at: number;
    content_revision: number;
  }> = [];
  fixture.table.add.mockImplementationOnce((batch) => {
    stored.push(...batch);
    return Promise.resolve();
  });
  sqlite.exec(
    "CREATE TRIGGER fail_commit BEFORE UPDATE OF is_ai_processed ON photos WHEN NEW.is_ai_processed=1 BEGIN SELECT RAISE(ABORT,'commit failure'); END"
  );
  reportBatch(rows);
  await expect(embedAllPhotos()).rejects.toThrow("commit failure");
  expect(
    db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, "ai.pendingEmbeddingWrite"))
      .get()
  ).toBeDefined();
  expect(photo(1)?.embeddingRevision).toBe(-1);
  sqlite.exec(
    "DROP TRIGGER fail_commit; UPDATE photos SET analysis_generation=1 WHERE id=2"
  );
  await fs.appendFile(path.join(runtime.root, "3.jpg"), "changed");
  stored.pop();
  const query = {
    where: () => query,
    select: () => query,
    toArray: async () => stored,
  };
  fixture.table.query.mockReturnValue(query);
  fixture.table.countRows.mockResolvedValueOnce(3);
  fixture.embed.mockImplementationOnce((inputs) => {
    expect(inputs.map((item) => item.id)).toEqual([2, 3, 4]);
    expect(photo(1)?.isAiProcessed).toBe(true);
    return Promise.resolve([]);
  });
  await embedAllPhotos();
  expect(fixture.embed).toHaveBeenCalledTimes(2);
  expect(
    db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, "ai.pendingEmbeddingWrite"))
      .get()
  ).toBeUndefined();
  expect(photo(2)?.isAiProcessed).toBe(false);
  expect(photo(3)?.isAiProcessed).toBe(false);
  expect(photo(4)?.isAiProcessed).toBe(false);
});

it("finishes pending tags without starting inference after the last commit", async () => {
  db.update(photos).set({ isAiProcessed: true }).run();
  fixture.table.countRows.mockResolvedValueOnce(4);
  addPendingAutoTagPhotoIds([1, 3]);
  await embedAllPhotos();
  expect(initWorkerPool).not.toHaveBeenCalled();
  expect(batchSuggestTags).toHaveBeenCalledWith([1, 3], expect.any(Function));
  expect(currentProgress).toMatchObject({
    phase: "complete",
    processed: 4,
    persisted: 4,
  });
});
