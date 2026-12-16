// @vitest-environment node
import type { Table } from "@lancedb/lancedb";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { photos } from "@/db/schema";
import { setColorTable } from "@/services/ai/state";
import {
  deleteColorVectors,
  searchByColorVector,
  upsertColorVector,
  upsertColorVectors,
  withVectorDbOperation,
} from "@/services/ai/vector-db";
import { getVectorSearchRevision } from "@/services/search-revision";

const state = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/db", () => ({ getDatabase: () => state.db }));

let sqlite: Database.Database;
beforeEach(() => {
  sqlite = new Database(":memory:");
  const db = drizzle(sqlite);
  migrate(db, { migrationsFolder: "drizzle" });
  db.insert(photos)
    .values({ id: 1, path: "/photo.jpg", filename: "photo.jpg" })
    .run();
  state.db = db;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setColorTable(null);
  sqlite.close();
});

describe("color vector state", () => {
  it("distinguishes a slow write from its waiting follower and clears both timers", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const write = withVectorDbOperation(
      () => new Promise<void>((resolve) => setTimeout(resolve, 11_000)),
      { kind: "color", count: 50 }
    );
    await vi.advanceTimersByTimeAsync(0);
    const queued = withVectorDbOperation(
      () => new Promise<void>((resolve) => setTimeout(resolve, 25)),
      { kind: "embedding", count: 20 }
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ kind: "color", phase: "running", waiting: 1 })
    );
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        kind: "embedding",
        phase: "queued",
        waiting: 1,
      })
    );
    await vi.advanceTimersByTimeAsync(11_000);
    await Promise.all([write, queued]);
    expect(info).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        kind: "embedding",
        ahead: 1,
        queueMs: 11_000,
        executionMs: 25,
        count: 20,
      })
    );
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("discards queued colors on a library switch even if IDs are reused", async () => {
    const table = { delete: vi.fn(), add: vi.fn() };
    setColorTable(table as unknown as Table);
    const previous = state.db;
    const write = upsertColorVector(1, 10, 20, 30);
    state.db = drizzle(sqlite);
    try {
      await write;
      expect(table.delete).not.toHaveBeenCalled();
      expect(table.add).not.toHaveBeenCalled();
    } finally {
      state.db = previous;
    }
  });

  it("serializes delete/add with searches and invalidates cached sessions", async () => {
    const events: string[] = [];
    let release: () => void = () => undefined;
    const pendingDelete = new Promise<void>((resolve) => {
      release = resolve;
    });
    const builder = {
      bypassVectorIndex: vi.fn().mockReturnThis(),
      distanceType: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      toArray: vi.fn(async () => {
        await Promise.resolve();
        events.push("query");
        return [{ photo_id: 1, _distance: 0, content_revision: 0 }];
      }),
      where: vi.fn().mockReturnThis(),
    };
    const table = {
      add: vi.fn(async () => {
        await Promise.resolve();
        events.push("add");
      }),
      delete: vi.fn(async () => {
        events.push("delete");
        await pendingDelete;
      }),
      vectorSearch: vi.fn(() => builder),
    };
    setColorTable(table as unknown as Table);
    const revision = getVectorSearchRevision();
    const writing = upsertColorVector(1, 255, 0, 0);
    await vi.waitFor(() => expect(table.delete).toHaveBeenCalledOnce());
    const searching = searchByColorVector(255, 0, 0, 1, [1], true);
    await Promise.resolve();
    expect(table.vectorSearch).not.toHaveBeenCalled();
    release();
    await writing;
    expect(await searching).toEqual([{ photoId: 1, distanceSquared: 0 }]);
    expect(events).toEqual(["delete", "add", "query"]);
    expect(getVectorSearchRevision()).not.toBe(revision);
  });

  it("invalidates after a partially failed replacement and after deletion", async () => {
    setColorTable({
      add: vi.fn().mockRejectedValue(new Error("failed after deletion")),
      delete: vi.fn().mockResolvedValue(undefined),
    } as unknown as Table);
    const before = getVectorSearchRevision();
    await expect(
      upsertColorVectors([{ photoId: 1, r: 255, g: 0, b: 0 }])
    ).rejects.toThrow("failed after deletion");
    const afterFailure = getVectorSearchRevision();
    expect(afterFailure).not.toBe(before);
    await deleteColorVectors([1]);
    expect(getVectorSearchRevision()).not.toBe(afterFailure);
  });
});
