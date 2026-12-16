/** @vitest-environment node */
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { expect, it, vi } from "vitest";
import { getDatabase } from "@/db";
import {
  drainVectorRemovals,
  queueVectorRemoval,
} from "@/services/ai/removal-journal";
import { cleanThumbnails, idBatches } from "@/services/library-batches";

it("binds 134289 virtual ids in bounded statements inside one transaction", () => {
  const db = new Database(":memory:");
  try {
    const ids = Array.from({ length: 134_289 }, (_, i) => i + 1);
    const groups = idBatches(ids);
    expect(Math.max(...groups.map((group) => group.length))).toBe(500);
    let count = 0;
    db.transaction(() => {
      for (const group of groups) {
        const statement = db.prepare(
          `SELECT count(*) FROM (VALUES ${group.map(() => "(?)").join(",")})`
        );
        count += Number(statement.pluck().get(...group));
      }
    })();
    expect(count).toBe(ids.length);
  } finally {
    db.close();
  }
});
it("does not fan out thumbnail cleanup over the whole library", async () => {
  let peak = 0,
    active = 0,
    removed = 0;
  await cleanThumbnails(
    Array.from({ length: 2000 }, (_, i) => String(i)),
    async () => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      removed++;
    }
  );
  expect(peak).toBe(4);
  expect(removed).toBe(2000);
});

vi.mock("@/db", () => ({ getDatabase: vi.fn() }));
it("retries a failed removal after restart and spares restored photos", async () => {
  const sqlite = new Database(":memory:");
  try {
    sqlite.exec(
      "CREATE TABLE app_settings(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE photos(id INTEGER PRIMARY KEY)"
    );
    const db = drizzle(sqlite) as unknown as ReturnType<typeof getDatabase>;
    vi.mocked(getDatabase).mockReturnValue(db);
    const ai = vi.fn().mockResolvedValue(undefined);
    const color = vi
      .fn()
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValue(undefined);
    queueVectorRemoval(db, [1, 2]);
    await drainVectorRemovals(db, ai, color);
    expect(color).toHaveBeenCalledWith([1, 2]);
    sqlite.exec("INSERT INTO photos VALUES (2)");
    await drainVectorRemovals(db, ai, color);
    await drainVectorRemovals(db, ai, color);
    expect(ai).toHaveBeenLastCalledWith([1]);
    expect(color).toHaveBeenLastCalledWith([1]);
    expect(color).toHaveBeenCalledTimes(2);
    expect(sqlite.prepare("SELECT * FROM app_settings").all()).toEqual([]);
  } finally {
    sqlite.close();
  }
});
