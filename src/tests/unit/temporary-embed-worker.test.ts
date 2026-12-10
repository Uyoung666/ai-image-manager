/** @vitest-environment node */
import { fork } from "node:child_process";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { getActiveEmbeddingWorkerAdapter } from "@/services/ai/model-config";
import { runTemporaryEmbedWorker } from "@/services/ai/temporary-embed-worker";
import {
  createEmbeddingBatchRecovery,
  EmbeddingDecoderCrash,
  EmbeddingWorkerError,
} from "@/services/ai/worker-failure";

function startWorker(mode: string, shouldStop = () => false) {
  const child = fork(
    path.resolve("src/tests/fixtures/temporary-embed-worker.mjs"),
    [],
    { execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"] }
  );
  const onClose = vi.fn();
  child.once("close", onClose);
  const result = runTemporaryEmbedWorker(child, {
    adapterId: "test",
    cacheDir: "",
    fingerprint: "test",
    init: { mode },
    log: vi.fn(),
    onProgress: vi.fn(),
    photos: [{ id: 1, path: "test.jpg" }],
    shouldStop,
    timeoutMs: mode === "hang" ? 350 : 15_000,
  });
  return { child, onClose, result };
}

it("waits for the successful temporary worker to close before returning", {
  timeout: 20_000,
}, async () => {
  const { onClose, result } = startWorker("success");
  await expect(result).resolves.toEqual([{ id: 1, vector: [1] }]);
  expect(onClose).toHaveBeenCalledExactlyOnceWith(0, null);
});

it.each([
  ["load-error", "runtime"],
  ["memory", "memory"],
  ["crash", "worker"],
  ["hang", "worker"],
])("reaps a real child after %s", { timeout: 20_000 }, async (mode, code) => {
  const { onClose, result } = startWorker(mode);
  await expect(result).rejects.toMatchObject({ code });
  expect(onClose).toHaveBeenCalledOnce();
});

it("reaps a paused child without waiting for inference timeout", async () => {
  const { onClose, result } = startWorker("hang", () => true);
  await expect(result).resolves.toEqual([]);
  expect(onClose).toHaveBeenCalledOnce();
});

it.runIf(process.platform === "win32")(
  "fails cleanly before loading a binding without its packaged DLL",
  { timeout: 20_000 },
  async () => {
    // Resolve the package entry to an isolated, absent installation. The real
    // Worker must report the missing DLL before attempting to load the binding.
    const adapter = getActiveEmbeddingWorkerAdapter(process.cwd());
    const child = fork(path.resolve("scripts/embed-worker.mjs"), [], {
      execArgv: [
        "--require",
        path.resolve("src/tests/fixtures/embedding-runtime-no-dll.cjs"),
      ],
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    const onClose = vi.fn();
    child.once("close", onClose);
    const result = runTemporaryEmbedWorker(child, {
      adapterId: adapter.adapterId,
      cacheDir: "",
      fingerprint: adapter.fingerprint,
      init: { adapter },
      log: vi.fn(),
      onProgress: vi.fn(),
      photos: [{ id: 1, path: "test.jpg" }],
      shouldStop: () => false,
      timeoutMs: 15_000,
    });
    await expect(result).rejects.toMatchObject({
      code: "runtime",
      message: "onnxruntime.dll is missing from the ONNX Runtime package",
    });
    expect(onClose).toHaveBeenCalledExactlyOnceWith(0, null);
  }
);

it("starts one temporary worker for a runtime failure with 27,751 pending photos", {
  timeout: 20_000,
}, async () => {
  const photos = Array.from({ length: 27_751 }, (_, id) => ({
    id,
    path: `test-${id}.jpg`,
  }));
  const dispatch = vi.fn(() => startWorker("load-error").result);
  const recover = createEmbeddingBatchRecovery(
    () => false,
    () => false,
    vi.fn()
  );
  async function runIndex() {
    for (let offset = 0; offset < photos.length; offset += 20) {
      await recover(photos.slice(offset, offset + 20), dispatch);
    }
  }
  await expect(runIndex()).rejects.toMatchObject({ code: "runtime" });
  expect(dispatch).toHaveBeenCalledOnce();
});

it("limits unknown processing errors to three attempts without splitting", async () => {
  const photos = [
    { id: 3, path: "test.jpg" },
    { id: 4, path: "test4.jpg" },
  ];
  const dispatch = vi.fn().mockRejectedValue(new Error("unknown exit"));
  const recover = createEmbeddingBatchRecovery(
    () => false,
    () => false,
    vi.fn()
  );
  await expect(recover(photos, dispatch)).rejects.toBeInstanceOf(
    EmbeddingWorkerError
  );
  expect(dispatch.mock.calls).toEqual([[photos], [photos], [photos]]);
});

it("isolates a confirmed decoder crash while continuing healthy photos", async () => {
  const photos = [
    { id: 1, path: "corrupt.jpg" },
    { id: 2, path: "test.jpg" },
  ];
  const dispatch = vi.fn((batch: typeof photos) => {
    if (batch.some(({ id }) => id === 1)) {
      throw new EmbeddingDecoderCrash("Decoder exited");
    }
    return Promise.resolve([{ id: 2, vector: [1] }]);
  });
  const recover = createEmbeddingBatchRecovery(
    () => false,
    () => false,
    vi.fn()
  );
  await expect(recover(photos, dispatch)).resolves.toEqual([
    expect.objectContaining({ id: 1, stage: "decode" }),
    { id: 2, vector: [1] },
  ]);
});
