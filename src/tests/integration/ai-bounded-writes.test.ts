import { connect } from "@lancedb/lancedb";
import { expect, it } from "vitest";
import { EmbeddingBuffer } from "@/services/ai/embedding-buffer";
import { EmbeddingWriter } from "@/services/ai/embedding-writer";
import {
  maintenanceFits,
  optimizeTable,
} from "@/services/ai/vector-maintenance";

it("reserves scratch space and a GiB of headroom", () => {
  expect(maintenanceFits(1000, 768, 2 ** 30)).toBe(false);
  expect(maintenanceFits(1000, 768, 2 ** 31)).toBe(true);
});

it.each([
  "photo_embeddings",
  "color_embeddings",
])("compacts %s without losing data or recent versions", async (name) => {
  const db = await connect("memory://");
  const row = (id: number) => ({
    photo_id: id,
    vector: [1, 0, 0],
    content_revision: 0,
    created_at: 1,
  });
  const table = await db.createTable(name, [row(0)]);
  try {
    const writer = new EmbeddingWriter(table, false);
    const failed = new Set<number>();
    const start = await table.version();
    const buffer = new EmbeddingBuffer(3, async (results) => {
      await writer.write(
        results.map((r) => row(r.id)),
        false,
        failed
      );
    });
    for (let i = 1; i <= 100; i += 5) {
      await buffer.reserve(5);
      buffer.push(
        Array.from({ length: 5 }, (_, j) => ({ id: i + j, vector: [1, 0, 0] })),
        5
      );
    }
    await buffer.finish();
    expect((await table.version()) - start).toBe(2);
    await writer.write([{ ...row(1), content_revision: 1 }], false, failed);
    for (let i = 101; i <= 112; i++) {
      await table.add([row(i)]);
    }
    await table.add([row(112)]);
    await new EmbeddingWriter(table, false).write([row(112)], false, failed);
    expect(failed.size).toBe(0);
    const before = await table.version();
    const stats = await optimizeTable(table);
    console.info(name, stats);
    expect(stats.compaction.fragmentsRemoved).toBeGreaterThan(
      stats.compaction.fragmentsAdded
    );
    expect(await table.countRows()).toBe(113);
    expect(await table.countRows("photo_id = 1 AND content_revision = 1")).toBe(
      1
    );
    expect(await table.countRows("photo_id = 112")).toBe(1);
    expect((await table.listVersions()).some((v) => v.version === before)).toBe(
      true
    );
  } finally {
    table.close();
    db.close();
  }
}, 30_000);

it("reconciles a lost add response and does not split system errors", async () => {
  const db = await connect("memory://");
  const row = {
    photo_id: 1,
    vector: [1, 0, 0],
    content_revision: 2,
    created_at: 12_345,
  };
  const table = await db.createTable("interrupted", [{ ...row, photo_id: 0 }]);
  try {
    const add = table.add.bind(table);
    let calls = 0;
    const uncertain = new Proxy(table, {
      get(target, prop) {
        if (prop === "add") {
          return async (rows: (typeof row)[]) => {
            calls++;
            if (calls > 1) {
              throw new Error("ENOSPC");
            }
            await add(rows);
            throw new Error("lost response");
          };
        }
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const writer = new EmbeddingWriter(uncertain, false);
    const failed = new Set<number>();
    expect(await writer.write([row], false, failed)).toEqual([row]);
    expect(await table.countRows("photo_id=1")).toBe(1);
    await expect(
      writer.write(
        [
          { ...row, photo_id: 2 },
          { ...row, photo_id: 3 },
        ],
        false,
        failed
      )
    ).rejects.toThrow("ENOSPC");
    expect(calls).toBe(2);
    expect(await table.countRows()).toBe(2);
  } finally {
    table.close();
    db.close();
  }
}, 30_000);
