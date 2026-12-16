/** @vitest-environment node */
import { expect, it, vi } from "vitest";
import { EmbeddingBuffer } from "@/services/ai/embedding-buffer";
import { summarizeMetric } from "@/services/ai/index-metrics";

it("coalesces 20 inference batches into two commits", async () => {
  const sizes: number[] = [];
  const buffer = new EmbeddingBuffer(768, (rows) => {
    sizes.push(rows.length);
  });
  for (let i = 0; i < 100; i += 5) {
    await buffer.reserve(5);
    buffer.push(
      Array.from({ length: 5 }, (_, j) => ({ id: i + j })),
      5
    );
  }
  await buffer.finish();
  expect(sizes).toEqual([50, 50]);
  expect(buffer.pending).toBe(0);
});
it.each([
  768, 8192,
])("includes running workers and slow writes in capacity for %i dimensions", async (dimensions) => {
  let release: () => void = () => undefined;
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  const buffer = new EmbeddingBuffer(dimensions, () => slow);
  expect(buffer.capacity).toBeLessThanOrEqual(200);
  expect(buffer.capacity * (dimensions * 8 + 256)).toBeLessThanOrEqual(
    8 * 1024 * 1024
  );
  await buffer.reserve(buffer.capacity);
  buffer.push([{ id: 1 }], 1);
  const granted = vi.fn();
  const next = buffer.reserve(1).then(granted);
  await Promise.resolve();
  expect(granted).not.toHaveBeenCalled();
  release();
  await next;
  buffer.push([], buffer.capacity);
  await buffer.finish();
  expect(buffer.pending).toBe(0);
});
it("surfaces asynchronous write failures at drain", async () => {
  const buffer = new EmbeddingBuffer(768, () => {
    throw new Error("disk full");
  });
  await buffer.reserve(1);
  buffer.push([{ id: 1 }], 1);
  await expect(buffer.finish()).rejects.toThrow("disk full");
});

it("does not reuse an expired merge deadline after a stalled write", async () => {
  vi.useFakeTimers();
  const gate = Promise.withResolvers<void>();
  const sizes: number[] = [];
  const buffer = new EmbeddingBuffer(768, async (rows) => {
    sizes.push(rows.length);
    await gate.promise;
  });
  const send = async (count: number) => {
    await buffer.reserve(count);
    buffer.push(
      Array.from({ length: count }, (_, id) => ({ id })),
      count
    );
  };
  try {
    await send(50);
    await send(50);
    await vi.advanceTimersByTimeAsync(10_000);
    await send(45);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(10);
    expect(sizes).toEqual([50, 50]);
    await send(5);
    await buffer.finish();
    expect(sizes).toEqual([50, 50, 50]);
  } finally {
    gate.resolve();
    await buffer.finish();
    vi.useRealTimers();
  }
});

it("aborts a full buffer without leaving a waiting worker or a late write", async () => {
  const publish = vi.fn();
  const buffer = new EmbeddingBuffer(768, publish);
  await buffer.reserve(buffer.capacity);
  const blocked = expect(buffer.reserve(1)).rejects.toThrow("buffer closed");
  await buffer.finish(true);
  await blocked;
  buffer.push([{ id: 1 }], 1);
  expect(buffer.pending).toBe(0);
  expect(publish).not.toHaveBeenCalled();
});
it("reports bounded timing percentiles", () => {
  expect(
    summarizeMetric(Array.from({ length: 100 }, (_, i) => 100 - i))
  ).toEqual({ n: 100, p50: 50, p95: 95, max: 100 });
});

it("flushes a partial batch at the two-second deadline", async () => {
  vi.useFakeTimers();
  const publish = vi.fn();
  const buffer = new EmbeddingBuffer(768, publish);
  try {
    await buffer.reserve(1);
    buffer.push([{ id: 1 }], 1);
    await vi.advanceTimersByTimeAsync(1999);
    expect(publish).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(publish).toHaveBeenCalledExactlyOnceWith([{ id: 1 }]);
  } finally {
    await buffer.finish();
    vi.useRealTimers();
  }
});
