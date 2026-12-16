import { sampleIndexMetrics } from "./index-metrics";
import type { EmbedWorkerResult } from "./worker-failure";

// Capacity includes dispatched workers and the batch currently being committed.
// Only the writer returns credits. There is at most one waiter per pool slot.
export class EmbeddingBuffer {
  private readonly queue: { result: EmbedWorkerResult; queuedAt: number }[] =
    [];
  private readonly waiters = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private writing?: Promise<void>;
  private error?: Error;
  private closed = false;
  private used = 0;
  private readonly bytes: number;
  readonly capacity: number;
  private readonly publish: (rows: EmbedWorkerResult[]) => Promise<void> | void;
  private schedule() {
    const oldest = this.queue[0];
    if (!oldest || this.writing || this.error) {
      return;
    }
    // A slow write can span several batches. Only the oldest uncommitted
    // result in this batch determines its deadline.
    const remaining = oldest.queuedAt + 2000 - performance.now();
    if (this.queue.length >= 50 || remaining <= 0) {
      this.flush();
    } else if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), Math.ceil(remaining));
    }
  }
  constructor(dimensions: number, publish: EmbeddingBuffer["publish"]) {
    this.publish = publish;
    this.bytes = dimensions * 8 + 256;
    this.capacity = Math.min(200, Math.floor((8 * 1024 * 1024) / this.bytes));
  }
  get pending() {
    return this.used;
  }
  async reserve(count: number) {
    if (count > this.capacity) {
      throw new Error("Embedding batch exceeds buffer capacity");
    }
    const started = performance.now();
    while (!(this.closed || this.error) && this.used + count > this.capacity) {
      this.flush();
      await new Promise<void>((resolve) => this.waiters.add(resolve));
    }
    if (this.error) {
      throw this.error;
    }
    if (this.closed) {
      throw new Error("Embedding buffer closed");
    }
    this.used += count;
    const bufferWaitMs = Math.round(performance.now() - started);
    sampleIndexMetrics({
      bufferWaitMs,
      pendingResults: this.used,
      pendingVectorBytes: this.used * this.bytes,
    });
  }
  private release(count: number) {
    this.used -= count;
    for (const resolve of this.waiters) {
      resolve();
    }
    this.waiters.clear();
  }
  push(results: EmbedWorkerResult[], reserved: number) {
    if (this.closed) {
      return;
    }
    if (results.length > reserved) {
      throw new Error("Unexpected worker result count");
    }
    this.release(reserved - results.length);
    if (this.error) {
      throw this.error;
    }
    if (!results.length) {
      return;
    }
    const queuedAt = performance.now();
    for (const result of results) {
      this.queue.push({ result, queuedAt });
    }
    this.schedule();
  }
  private flush() {
    if (this.writing || this.error || !this.queue.length) {
      return;
    }
    clearTimeout(this.timer);
    this.timer = undefined;
    const batchMergeWaitMs = Math.round(
      performance.now() - this.queue[0].queuedAt
    );
    const rows = this.queue.splice(0, 50).map(({ result }) => result);
    sampleIndexMetrics({ batchMergeWaitMs });
    this.writing = Promise.resolve()
      .then(() => this.publish(rows))
      .catch((error: unknown) => {
        this.error = error instanceof Error ? error : new Error(String(error));
      })
      .finally(() => {
        this.writing = undefined;
        this.release(rows.length);
        this.schedule();
      });
  }
  async finish(discard = false) {
    this.closed = true;
    this.release(0);
    if (discard) {
      this.queue.length = 0;
    }
    while (!this.error && (this.queue.length || this.writing)) {
      this.flush();
      await this.writing;
    }
    clearTimeout(this.timer);
    this.used = 0;
    this.queue.length = 0;
    if (this.error) {
      throw this.error;
    }
  }
}
