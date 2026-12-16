import { statfs } from "node:fs/promises";
import type { Table } from "@lancedb/lancedb";
import { eq } from "drizzle-orm";
import { getDatabase } from "@/db";
import { appSettings } from "@/db/schema";

const DAY = 86_400_000;
const changes = new WeakMap<Table, number>();
export function noteVectorChanges(table: Table, count: number) {
  changes.set(table, (changes.get(table) ?? 0) + count);
}

export function maintenanceFits(
  rows: number,
  dimensions: number,
  available: number
) {
  return available >= 2 ** 30 + 2 * rows * (dimensions * 4 + 128);
}

export async function optimizeTable(table: Table) {
  return await table.optimize({
    cleanupOlderThan: new Date(Date.now() - 7 * DAY),
    deleteUnverified: false,
  });
}

interface Checkpoint {
  failures: number;
  retry: number;
  rows: number;
  success: number;
  version: number;
}

export async function maintainTable(
  table: Table,
  name: string,
  dimensions: number,
  root: string,
  idle: () => boolean
) {
  const db = getDatabase();
  const key = `ai.maintenance.${name}`;
  const saved = db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, key))
    .get();
  const state: Checkpoint = saved
    ? JSON.parse(saved.value)
    : { success: 0, version: 0, rows: 0, failures: 0, retry: 0 };
  const now = Date.now();
  if (now - state.success < DAY || now < state.retry) {
    return;
  }
  const checkpoint = () => {
    if (db !== getDatabase()) {
      return;
    }
    const value = JSON.stringify(state);
    db.insert(appSettings)
      .values({ key, value })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value, updatedAt: Date.now() },
      })
      .run();
  };
  try {
    const version = await table.version();
    if (!idle() || version <= 1) {
      return;
    }
    const rows = await table.countRows();
    const writes = version - state.version;
    const changed = Math.max(
      changes.get(table) ?? 0,
      Math.abs(rows - state.rows)
    );
    if (
      state.success &&
      writes >= 0 &&
      writes < 100 &&
      changed < 100_000 &&
      now - state.success < 7 * DAY
    ) {
      state.retry = now + 3_600_000;
      checkpoint();
      return;
    }
    const disk = await statfs(root);
    if (!maintenanceFits(rows, dimensions, disk.bavail * disk.bsize)) {
      console.warn("[AI] Maintenance skipped", { name, reason: "space" });
      state.retry = now + 3_600_000;
      checkpoint();
      return;
    }
    if (!idle()) {
      return;
    }
    const start = performance.now();
    const stats = await optimizeTable(table);
    const after = await table.countRows();
    if (after !== rows) {
      throw new Error("Maintenance row count mismatch");
    }
    state.version = await table.version();
    state.rows = after;
    state.success = Date.now();
    state.retry = 0;
    state.failures = 0;
    changes.delete(table);
    console.info("[AI] Maintenance", {
      name,
      writes,
      changed,
      version,
      rows,
      after,
      afterVersion: state.version,
      maintenanceMs: Math.round(performance.now() - start),
      ...stats.compaction,
      ...stats.prune,
    });
  } catch (error) {
    state.failures++;
    state.retry = Date.now() + Math.min(DAY, 60_000 * 2 ** state.failures);
    console.warn("[AI] Maintenance deferred", {
      name,
      retry: state.retry,
      reason: error instanceof Error ? error.name : "unknown",
    });
  }
  checkpoint();
}
