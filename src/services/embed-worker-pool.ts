import { type ChildProcess, fork } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app } from "electron";
import type { SerializedWorkerAdapter } from "@/services/ai/model-adapter";
import { getActiveEmbeddingWorkerAdapter } from "@/services/ai/model-config";
import {
  checkEmbeddingResultFailures,
  createEmbeddingBatchRecovery,
  EmbeddingDecoderCrash,
  EmbeddingWorkerError,
  type EmbedWorkerResult as EmbedResult,
  embeddingWorkerError,
  isEmbeddingMemoryError,
} from "@/services/ai/worker-failure";
import { captureWorkerOutput } from "@/services/diagnostics/worker-output";
import { probeEmbeddingGpuCapability } from "@/services/gpu-detector";
import { trackChildProcess } from "@/services/tracked-child-processes";
import { getDataPath } from "@/utils/data-path";
import { isHeifInput } from "../../scripts/heif-decoder.mjs";
import { EmbeddingBuffer } from "./ai/embedding-buffer";
import { sampleIndexMetrics } from "./ai/index-metrics";

export type EmbeddingExecutionProvider = "cpu" | "directml";

export class EmbeddingProviderError extends Error {
  readonly code = "GPU_PROVIDER_FAILED";

  constructor(message: string) {
    super(message);
    this.name = "EmbeddingProviderError";
  }
}

export function isEmbeddingProviderError(error: unknown): boolean {
  return (
    error instanceof EmbeddingProviderError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "GPU_PROVIDER_FAILED")
  );
}

type WorkerStatus = "initializing" | "idle" | "busy" | "dead";

interface WorkerSlot {
  completedIds?: Set<number>;
  consecutiveFailures: number;
  generation: number;
  index: number;
  initError?: Error;
  onPhotoProgress?: (id: number) => void;
  pendingReject: ((err: Error) => void) | null;
  pendingResolve: ((results: EmbedResult[]) => void) | null;
  photoIds?: Set<number>;
  process: ChildProcess;
  progressLatencyMaxMs?: number;
  requestId?: number;
  stage?: string;
  status: WorkerStatus;
  timeoutId?: ReturnType<typeof setTimeout> | null;
}

const GIF_EXTENSION = /\.gif$/i;

interface QueuedRequest {
  onPhotoProgress?: (id: number) => void;
  photos: Array<{ id: number; path: string }>;
  reject: (err: Error) => void;
  resolve: (results: EmbedResult[]) => void;
}

interface EmbedPoolConfig {
  batchSize: number;
  intraOpNumThreads: number;
  workers: number;
}

type EmbedBatchResultCallback = (
  results: EmbedResult[],
  batch: Array<{ id: number; path: string }>
) => Promise<void> | void;

const DEFAULT_BATCH_SIZE = 20;
const WORKER_TIMEOUT = 300_000;
const MAX_CONSECUTIVE_FAILURES = 3;
const RESPAWN_DELAY_MS = 1000;
const L2_NORM_TOLERANCE = 1e-3;

let slots: WorkerSlot[] = [];
let requestQueue: QueuedRequest[] = [];
let modelPath: string | null = null;
let workerAdapter: SerializedWorkerAdapter | null = null;
let poolUseGPU = false;
let poolExecutionProvider: EmbeddingExecutionProvider = "cpu";
let initialized = false;
let poolSize = 0;
let poolBatchSize = DEFAULT_BATCH_SIZE;
let poolIntraOpNumThreads = 1;
let poolGeneration = 0;
let nextRequestId = 0;
let activePoolKey: string | null = null;
let initializationKey: string | null = null;
let initializationPromise: Promise<void> | null = null;
let gpuProviderFailure: EmbeddingProviderError | null = null;

/** Per-worker init progress: Map<workerIndex, percent 0-100> */
const workerInitProgress = new Map<number, number>();

function parsePositiveInt(value: string | undefined): number | null {
  if (!value) {
    return null;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function validateEmbedResults(results: unknown): EmbedResult[] {
  if (!Array.isArray(results)) {
    throw new Error("Invalid image embedding result: expected an array");
  }
  const dimensions = workerAdapter?.image.dimensions ?? 768;
  for (const entry of results) {
    if (!entry || typeof entry !== "object") {
      throw new Error("Invalid image embedding result entry");
    }
    const result = entry as EmbedResult;
    if (result.vector === undefined) {
      if (typeof result.error !== "string" || result.error.length === 0) {
        throw new Error(
          `Invalid image embedding result for id ${String(result.id)}: missing vector or error`
        );
      }
      continue;
    }
    if (
      !Array.isArray(result.vector) ||
      result.vector.length !== dimensions ||
      result.vector.some((value) => !Number.isFinite(value))
    ) {
      throw new Error(
        `Invalid image embedding result for id ${String(result.id)}: expected ${dimensions} finite values`
      );
    }
    const norm = Math.sqrt(
      result.vector.reduce((sum, value) => sum + value * value, 0)
    );
    if (!Number.isFinite(norm) || Math.abs(norm - 1) > L2_NORM_TOLERANCE) {
      throw new Error(
        `Invalid image embedding result for id ${String(result.id)}: expected an L2-normalized vector`
      );
    }
  }
  return results as EmbedResult[];
}

export function resolveEmbedPoolConfig(
  cpuCount = os.cpus().length,
  useGPU = false,
  env: NodeJS.ProcessEnv = process.env
): EmbedPoolConfig {
  const safeCpuCount = Math.max(1, cpuCount);
  // Keep defaults conservative for both CPU and DirectML. DirectML uses the
  // same pool sizing but its worker session applies its own safe ORT options.
  let defaultWorkers = 1;
  if ((useGPU && safeCpuCount >= 8) || safeCpuCount >= 12) {
    defaultWorkers = 2;
  }
  const maxWorkers = Math.max(1, Math.min(3, safeCpuCount - 1 || 1));
  const workers = Math.max(
    1,
    Math.min(
      parsePositiveInt(env.AI_EMBED_WORKERS) ?? defaultWorkers,
      maxWorkers
    )
  );

  const maxThreadsPerWorker = Math.max(
    1,
    Math.floor(Math.max(1, safeCpuCount - 1) / workers)
  );
  const defaultThreads = Math.max(1, Math.min(4, maxThreadsPerWorker));
  const intraOpNumThreads = Math.max(
    1,
    Math.min(
      parsePositiveInt(env.AI_EMBED_THREADS) ?? defaultThreads,
      maxThreadsPerWorker
    )
  );

  const batchSize = Math.max(
    1,
    Math.min(
      parsePositiveInt(env.AI_EMBED_BATCH_SIZE) ?? DEFAULT_BATCH_SIZE,
      100
    )
  );

  return { batchSize, intraOpNumThreads, workers };
}

function findWorkerScript(): string {
  if (app.isPackaged) {
    // Preferred: app.asar.unpacked/scripts/embed-worker.mjs — sibling of
    // app.asar.unpacked/node_modules/, so ESM `import sharp from "sharp"`
    // resolves correctly via Node's normal node_modules lookup.
    const unpacked = path.join(
      process.resourcesPath,
      "app.asar.unpacked",
      "scripts",
      "embed-worker.mjs"
    );
    if (fs.existsSync(unpacked)) {
      return unpacked;
    }
    // Backward-compat: legacy extraResource layout (resources/scripts/...).
    const bundled = path.join(
      process.resourcesPath,
      "scripts",
      "embed-worker.mjs"
    );
    if (fs.existsSync(bundled)) {
      return bundled;
    }
  }
  const cwd = process.cwd();
  const candidate = path.join(cwd, "scripts", "embed-worker.mjs");
  if (fs.existsSync(candidate)) {
    return candidate;
  }
  const alt = path.join(app.getAppPath(), "scripts", "embed-worker.mjs");
  if (fs.existsSync(alt)) {
    return alt;
  }
  throw new Error("embed-worker.mjs not found");
}

function isCurrentSlot(slot: WorkerSlot): boolean {
  return slot.generation === poolGeneration && slots[slot.index] === slot;
}

function spawnWorker(index: number, generation: number): WorkerSlot {
  const workerScript = findWorkerScript();
  let child: ChildProcess;
  try {
    child = trackChildProcess(
      fork(workerScript, [], {
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      })
    );
  } catch (error) {
    throw embeddingWorkerError(getErrorMessage(error));
  }
  captureWorkerOutput(child, `embed-worker-${index}`);

  const slot: WorkerSlot = {
    process: child,
    generation,
    index,
    status: "initializing",
    pendingResolve: null,
    pendingReject: null,
    consecutiveFailures: 0,
  };

  let stderr = "";
  child.stderr?.on("data", (data: Buffer) => {
    const lines = data.toString().trim();
    stderr = (stderr + lines).slice(-4096);
    if (lines) {
      console.error(`[Pool Worker ${index}] ${lines}`);
      try {
        const logDir = path.join(app.getPath("userData"), "logs");
        fs.mkdirSync(logDir, { recursive: true });
        fs.writeFileSync(
          path.join(logDir, "ai-worker.log"),
          `${new Date().toISOString()} [Pool Worker ${index}] ${lines}\n`,
          { flag: "a" }
        );
      } catch {
        /* best-effort */
      }
    }
  });

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: worker IPC handler keeps progress, lifecycle, and stale-result validation together.
  child.on("message", (msg: unknown) => {
    const message = msg as {
      error?: string;
      adapterId?: string;
      fingerprint?: string;
      percent?: number;
      provider?: EmbeddingExecutionProvider;
      results?: EmbedResult[];
      type?: string;
      requestId?: number;
      id?: number;
      stage?: string;
      timings?: Record<string, number>;
      completedAt?: number;
    };
    if (!isCurrentSlot(slot)) {
      return;
    }
    if (
      ["photo-progress", "photo-stage", "result", "provider-error"].includes(
        message.type ?? ""
      ) &&
      (slot.status !== "busy" ||
        message.requestId !== slot.requestId ||
        message.adapterId !== workerAdapter?.adapterId ||
        message.fingerprint !== workerAdapter?.fingerprint)
    ) {
      return;
    }
    if (message.type === "photo-stage") {
      if (typeof message.id === "number" && slot.photoIds?.has(message.id)) {
        slot.stage = message.stage;
      }
      return;
    }
    if (message.type === "photo-progress") {
      if (
        typeof message.id === "number" &&
        slot.photoIds?.has(message.id) &&
        !slot.completedIds?.has(message.id)
      ) {
        slot.stage = undefined;
        slot.completedIds?.add(message.id);
        if (typeof message.completedAt === "number") {
          slot.progressLatencyMaxMs = Math.max(
            slot.progressLatencyMaxMs ?? 0,
            Date.now() - message.completedAt
          );
        }
        slot.onPhotoProgress?.(message.id);
      }
      return;
    }
    if (
      ["result", "provider-error", "init-error", "ready"].includes(
        message.type ?? ""
      ) &&
      slot.timeoutId
    ) {
      clearTimeout(slot.timeoutId);
      slot.timeoutId = null;
    }
    if (message.type === "init-progress") {
      if (!isCurrentSlot(slot)) {
        return;
      }
      const pct = Number(message.percent ?? 0);
      workerInitProgress.set(index, pct);
      return;
    }
    if (message.type === "init-error") {
      console.error(
        `[Pool] Worker ${index} init failed: ${message.error || "unknown error"}`
      );
      const error = embeddingWorkerError(
        message.error || "Embedding worker initialization failed",
        message.stage === "loading-runtime" ? "runtime" : "worker"
      );
      handleWorkerDeath(slot, error);
      slot.process.kill();
      return;
    }
    if (message.type === "provider-error") {
      const detail = message.error || "DirectML image embedding failed";
      if (isEmbeddingMemoryError(detail)) {
        handleWorkerDeath(slot, embeddingWorkerError(detail));
        slot.process.kill();
      } else {
        failGpuPool(new EmbeddingProviderError(detail));
      }
      return;
    }
    if (message.type === "ready") {
      if (!isCurrentSlot(slot)) {
        return;
      }
      if (
        !workerAdapter ||
        message.adapterId !== workerAdapter.adapterId ||
        message.fingerprint !== workerAdapter.fingerprint
      ) {
        console.error(
          `[Pool] Worker ${index} reported stale identity on ready`
        );
        slot.process.kill();
        handleWorkerDeath(slot);
        return;
      }
      workerInitProgress.set(index, 100);
      slot.status = "idle";
      console.log(
        `[Pool] Worker ${index} ready provider=${message.provider ?? "unknown"}`
      );
      if (message.provider && message.provider !== poolExecutionProvider) {
        failGpuPool(
          new EmbeddingProviderError(
            `Embedding worker selected ${message.provider} instead of ${poolExecutionProvider}`
          )
        );
        return;
      }
      drainQueue();
      return;
    }
    if (message.type === "result" && slot.status === "busy") {
      if (message.timings) {
        sampleIndexMetrics({
          workerPrepareMs: message.timings.prepareMs,
          inferenceMs: message.timings.inferenceMs,
        });
        message.timings.progressLatencyMaxMs = slot.progressLatencyMaxMs ?? 0;
        console.log(
          `[Pool] Worker ${index} batch timing ${JSON.stringify(message.timings)}`
        );
      }
      const resolve = slot.pendingResolve;
      const reject = slot.pendingReject;
      slot.pendingResolve = null;
      slot.pendingReject = null;
      slot.status = "idle";
      slot.consecutiveFailures = 0;
      if (
        !workerAdapter ||
        message.adapterId !== workerAdapter.adapterId ||
        message.fingerprint !== workerAdapter.fingerprint
      ) {
        reject?.(new Error("Stale embedding worker result discarded"));
      } else {
        try {
          const results = validateEmbedResults(message.results);
          checkEmbeddingResultFailures(results);
          if (
            results.some((result) => !slot.photoIds?.has(result.id)) ||
            new Set(results.map((result) => result.id)).size !== results.length
          ) {
            throw new Error(
              "Invalid image embedding result: unexpected or duplicate photo ID"
            );
          }
          resolve?.(results);
        } catch (error) {
          reject?.(error instanceof Error ? error : new Error(String(error)));
          if (error instanceof EmbeddingWorkerError) {
            handleWorkerDeath(slot, error);
            slot.process.kill();
            return;
          }
        }
      }
      drainQueue();
    }
  });

  child.on("exit", (code, signal) => {
    console.warn(
      `[Pool] Worker ${index} exited (code=${code}, signal=${signal})`
    );
    const detail = `Worker ${index} exited (code=${code}, signal=${signal}): ${stderr}`;
    let failure: Error | undefined;
    if (isEmbeddingMemoryError(detail)) {
      failure = embeddingWorkerError(detail);
    } else if (slot.stage === "decode") {
      failure = new EmbeddingDecoderCrash(detail);
    }
    handleWorkerDeath(slot, failure);
  });

  child.on("error", (err) => {
    console.error(`[Pool] Worker ${index} error:`, err.message);
    handleWorkerDeath(slot, embeddingWorkerError(err.message));
  });

  return slot;
}

function failGpuPool(error: EmbeddingProviderError): void {
  if (gpuProviderFailure) {
    return;
  }
  gpuProviderFailure = error;
  initialized = false;
  activePoolKey = null;
  poolUseGPU = false;
  poolGeneration++;
  const oldSlots = slots;
  slots = [];
  workerInitProgress.clear();

  for (const request of requestQueue) {
    request.reject(error);
  }
  requestQueue = [];

  for (const slot of oldSlots) {
    if (slot.timeoutId) {
      clearTimeout(slot.timeoutId);
      slot.timeoutId = null;
    }
    slot.pendingResolve = null;
    slot.pendingReject?.(error);
    slot.pendingReject = null;
    slot.status = "dead";
    try {
      slot.process.kill();
    } catch {
      /* best-effort */
    }
  }
  console.error(`[Pool] DirectML embedding pool failed: ${error.message}`);
}

function handleWorkerDeath(slot: WorkerSlot, failure?: Error): void {
  if (slot.status === "dead") {
    return;
  }

  // Only initialization/inference crashes implicate the GPU provider.
  // Decoder crashes remain per-batch failures and retain the selected provider.
  if (slot.status === "initializing") {
    slot.initError =
      failure ?? embeddingWorkerError(`Worker ${slot.index} died during init`);
  }
  if (
    isCurrentSlot(slot) &&
    poolExecutionProvider === "directml" &&
    !(
      failure instanceof EmbeddingWorkerError &&
      (failure.code === "memory" || failure.code === "runtime")
    ) &&
    (slot.status === "initializing" ||
      (slot.status === "busy" && slot.stage === "inference"))
  ) {
    failGpuPool(
      new EmbeddingProviderError(
        `DirectML worker ${slot.index} exited during embedding`
      )
    );
    return;
  }

  const reject = slot.pendingReject;
  slot.status = "dead";
  slot.pendingResolve = null;
  slot.pendingReject = null;
  slot.consecutiveFailures++;

  reject?.(failure ?? new Error(`Worker ${slot.index} died during processing`));

  // A previous pool generation may exit after shutdown or replacement. It must
  // never mutate or respawn into the current pool.
  if (!isCurrentSlot(slot)) {
    return;
  }

  const aliveCount = slots.filter((s) => s.status !== "dead").length;
  if (failure instanceof EmbeddingWorkerError) {
    for (const req of requestQueue.splice(0)) {
      req.reject(failure);
    }
    return;
  }
  if (aliveCount === 0) {
    initialized = false;
    // Reject all queued requests
    for (const req of requestQueue) {
      req.reject(failure ?? new Error("All workers died, pool reset"));
    }
    requestQueue = [];
    return;
  }

  // Initialization failures are handled by startWorkerPool(). Only a fully
  // initialized generation may replace one failed worker in place.
  if (!initialized) {
    return;
  }
  scheduleWorkerReplacement(slot);
}

function scheduleWorkerReplacement(slot: WorkerSlot): void {
  if (
    slot.consecutiveFailures < MAX_CONSECUTIVE_FAILURES &&
    modelPath &&
    workerAdapter
  ) {
    const generation = slot.generation;
    setTimeout(() => respawnWorker(slot, generation), RESPAWN_DELAY_MS);
  } else if (slot.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
    console.warn(
      `[Pool] Worker ${slot.index} exceeded max failures (${MAX_CONSECUTIVE_FAILURES}), not respawning`
    );
  }
}

function respawnWorker(slot: WorkerSlot, generation: number): void {
  if (
    slot.status !== "dead" ||
    generation !== poolGeneration ||
    slots[slot.index] !== slot ||
    !initialized
  ) {
    return;
  }
  console.log(
    `[Pool] Respawning worker ${slot.index} (attempt ${slot.consecutiveFailures})`
  );
  let replacement: WorkerSlot;
  try {
    replacement = spawnWorker(slot.index, generation);
  } catch (error) {
    for (const request of requestQueue.splice(0)) {
      request.reject(embeddingWorkerError(getErrorMessage(error)));
    }
    return;
  }
  replacement.consecutiveFailures = slot.consecutiveFailures;
  slots[slot.index] = replacement;
  sendWorkerInit(replacement);
}

function sendWorkerInit(slot: WorkerSlot): void {
  slot.process.send(
    {
      type: "init",
      cacheDir: path.join(getDataPath(), "thumbnails"),
      adapter: workerAdapter,
      execution: {
        provider: poolExecutionProvider,
        intraOpNumThreads: poolIntraOpNumThreads,
      },
    },
    (error) => {
      if (error) {
        handleWorkerDeath(slot, embeddingWorkerError(error.message));
        slot.process.kill();
      }
    }
  );
}

function drainQueue(): void {
  while (requestQueue.length > 0) {
    const idleSlot = slots.find((s) => s.status === "idle");
    if (!idleSlot) {
      break;
    }

    const request = requestQueue.shift();
    if (!request) {
      break;
    }
    dispatchToSlot(
      idleSlot,
      request.photos,
      request.resolve,
      request.reject,
      request.onPhotoProgress
    );
  }
}

function dispatchToSlot(
  slot: WorkerSlot,
  photos: Array<{ id: number; path: string }>,
  resolve: (results: EmbedResult[]) => void,
  reject: (err: Error) => void,
  onPhotoProgress?: (id: number) => void
): void {
  slot.requestId = ++nextRequestId;
  slot.progressLatencyMaxMs = 0;
  slot.photoIds = new Set(photos.map((photo) => photo.id));
  slot.completedIds = new Set();
  slot.onPhotoProgress = onPhotoProgress;
  slot.stage = undefined;
  slot.status = "busy";
  slot.pendingResolve = resolve;
  slot.pendingReject = reject;

  console.log(
    `[Pool] Dispatching ${photos.length} photos to Worker ${slot.index}`
  );

  slot.timeoutId = setTimeout(() => {
    if (slot.status === "busy" && slot.pendingReject) {
      if (poolExecutionProvider === "directml" && slot.stage === "inference") {
        failGpuPool(
          new EmbeddingProviderError(
            `DirectML worker ${slot.index} timed out during embedding`
          )
        );
        return;
      }
      const rej = slot.pendingReject;
      slot.pendingResolve = null;
      slot.pendingReject = null;
      slot.process.kill();
      rej(embeddingWorkerError(`Worker ${slot.index} timed out`));
      handleWorkerDeath(slot);
    }
  }, WORKER_TIMEOUT);

  slot.process.send({
    type: "embed",
    requestId: slot.requestId,
    photos,
  });
}

function createPoolKey(
  adapter: SerializedWorkerAdapter,
  executionProvider: EmbeddingExecutionProvider
): string {
  return JSON.stringify({
    adapterId: adapter.adapterId,
    fingerprint: adapter.fingerprint,
    modelRoot: adapter.modelRoot,
    executionProvider,
  });
}

export async function resolveEmbeddingExecutionProvider(
  mp: string,
  useGPU: boolean
): Promise<EmbeddingExecutionProvider> {
  if (!useGPU || process.platform !== "win32" || process.arch !== "x64") {
    return "cpu";
  }
  try {
    const result = await probeEmbeddingGpuCapability(mp);
    if (result.dmlAvailable) {
      console.log(
        `[Pool] SigLIP DirectML probe passed in ${result.probeTimeMs}ms`
      );
      return "directml";
    }
    console.warn(
      `[Pool] SigLIP DirectML unavailable; using CPU: ${result.error || "unknown reason"}`
    );
  } catch (error) {
    console.warn(
      `[Pool] SigLIP DirectML probe failed; using CPU: ${getErrorMessage(error)}`
    );
  }
  return "cpu";
}

async function startWorkerPool(
  mp: string,
  executionProvider: EmbeddingExecutionProvider,
  key: string
): Promise<void> {
  const generation = ++poolGeneration;
  modelPath = mp;
  workerAdapter = getActiveEmbeddingWorkerAdapter(mp);
  poolUseGPU = executionProvider === "directml";
  poolExecutionProvider = executionProvider;
  gpuProviderFailure = null;
  slots = [];
  requestQueue = [];
  workerInitProgress.clear();

  const config = resolveEmbedPoolConfig(
    os.cpus().length,
    executionProvider === "directml"
  );
  // 每个 worker ~200MB，2 个 = 400MB，4 核以上可以 3 个
  // 4 个 worker 在 8GB 机器上容易触发 OOM
  poolSize = config.workers;
  poolBatchSize = config.batchSize;
  poolIntraOpNumThreads = config.intraOpNumThreads;
  const workerScript = findWorkerScript();
  console.log(
    `[Pool] Starting ${poolSize} persistent workers (provider=${poolExecutionProvider}, ${poolIntraOpNumThreads} ORT threads each, batch=${poolBatchSize}): ${workerScript}`
  );

  try {
    for (let i = 0; i < poolSize; i++) {
      slots.push(spawnWorker(i, generation));
    }
    const initializingSlots = [...slots];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        clearInterval(check);
        reject(embeddingWorkerError("Worker pool init timed out"));
      }, 60_000);
      const check = setInterval(() => {
        const failed = initializingSlots.find((slot) => slot.status === "dead");
        if (
          failed ||
          initializingSlots.every((slot) => slot.status === "idle")
        ) {
          clearTimeout(timer);
          clearInterval(check);
          if (failed) {
            reject(
              failed.initError ??
                embeddingWorkerError(`Worker ${failed.index} died during init`)
            );
          } else {
            resolve();
          }
        }
      }, 50);
      for (const slot of initializingSlots) {
        sendWorkerInit(slot);
      }
    });
    if (generation !== poolGeneration) {
      throw new Error("Worker pool initialization superseded");
    }
    console.log(`[Pool] All ${poolSize} workers ready`);
    initialized = true;
    activePoolKey = key;
  } catch (error) {
    if (generation === poolGeneration) {
      initialized = false;
      activePoolKey = null;
      for (const slot of slots) {
        slot.status = "dead";
        try {
          slot.process.kill();
        } catch {
          /* best-effort */
        }
      }
      slots = [];
      workerInitProgress.clear();
    }
    throw error;
  }
}

/** Start the persistent worker pool exactly once for a given configuration. */
export function initWorkerPool(
  mp: string,
  useGPU = false,
  shouldStop?: () => boolean
): Promise<void> {
  if (shouldStop?.()) {
    return Promise.reject(new Error("Worker pool initialization stopped"));
  }
  const adapter = getActiveEmbeddingWorkerAdapter(mp);
  const requestedProvider: EmbeddingExecutionProvider = useGPU
    ? "directml"
    : "cpu";
  const requestedKey = createPoolKey(adapter, requestedProvider);

  if (
    initialized &&
    activePoolKey === requestedKey &&
    slots.some((slot) => slot.status !== "dead")
  ) {
    return Promise.resolve();
  }

  if (initializationPromise) {
    if (initializationKey === requestedKey) {
      return initializationPromise;
    }
    return initializationPromise
      .catch(() => undefined)
      .then(() => initWorkerPool(mp, useGPU, shouldStop));
  }

  if (initialized || slots.length > 0) {
    shutdownPool();
  }

  initializationKey = requestedKey;
  if (!useGPU || process.platform !== "win32") {
    const pending = startWorkerPool(
      mp,
      "cpu",
      createPoolKey(adapter, "cpu")
    ).finally(() => {
      if (initializationPromise === pending) {
        initializationPromise = null;
        initializationKey = null;
      }
    });
    initializationPromise = pending;
    return pending;
  }

  const pending = (async () => {
    const executionProvider = await resolveEmbeddingExecutionProvider(
      mp,
      useGPU
    );
    if (shouldStop?.()) {
      throw new Error("Worker pool initialization stopped");
    }
    const key = createPoolKey(adapter, executionProvider);

    if (
      initialized &&
      activePoolKey === key &&
      slots.some((slot) => slot.status !== "dead")
    ) {
      return;
    }

    if (initialized || slots.length > 0) {
      shutdownPool();
    }

    try {
      await startWorkerPool(mp, executionProvider, key);
    } catch (error) {
      if (
        shouldStop?.() ||
        executionProvider !== "directml" ||
        (error instanceof EmbeddingWorkerError && error.code !== "worker")
      ) {
        throw error;
      }

      console.warn(
        `[Pool] DirectML worker initialization failed; restarting with CPU: ${getErrorMessage(error)}`
      );
      shutdownPool();
      await startWorkerPool(mp, "cpu", createPoolKey(adapter, "cpu"));
    }
  })().finally(() => {
    if (initializationPromise === pending) {
      initializationPromise = null;
      initializationKey = null;
    }
  });
  initializationPromise = pending;
  return pending;
}

/** Send a batch of photos to an available worker for embedding. */
function dispatchBatch(
  photos: Array<{ id: number; path: string }>,
  onPhotoProgress?: (id: number) => void,
  shouldStop?: () => boolean
): Promise<EmbedResult[]> {
  return new Promise((resolve, reject) => {
    // Auto-reinitialize if pool is dead
    if (!initialized || slots.every((s) => s.status === "dead")) {
      if (!modelPath) {
        reject(new Error("Worker pool not initialized and no model path"));
        return;
      }
      initWorkerPool(modelPath, poolUseGPU, shouldStop)
        .then(() => {
          if (shouldStop?.()) {
            resolve([]);
            return;
          }
          const idleSlot = slots.find((s) => s.status === "idle");
          if (idleSlot) {
            dispatchToSlot(idleSlot, photos, resolve, reject, onPhotoProgress);
          } else {
            requestQueue.push({ photos, resolve, reject, onPhotoProgress });
          }
        })
        .catch(reject);
      return;
    }

    const idleSlot = slots.find((s) => s.status === "idle");
    if (idleSlot) {
      dispatchToSlot(idleSlot, photos, resolve, reject, onPhotoProgress);
    } else {
      requestQueue.push({ photos, resolve, reject, onPhotoProgress });
    }
  });
}

function sendWorkerAbort(child: ChildProcess): void {
  if (!child.connected) {
    return;
  }
  // A worker can disconnect after the check. Node reports send failures via
  // the callback instead of emitting a child process error when one is supplied.
  child.send({ type: "abort" }, (error) => {
    if (
      error &&
      (error as NodeJS.ErrnoException).code !== "ERR_IPC_CHANNEL_CLOSED"
    ) {
      child.emit("error", error);
    }
  });
}

/** Send abort signal to all running workers (best-effort mid-batch interrupt). */
export function abortAllWorkers(): void {
  for (const slot of slots) {
    sendWorkerAbort(slot.process);
  }
}

/** Shut down all workers gracefully. */
export function shutdownPool(): void {
  const oldSlots = slots;
  const shutdownError = new Error("Worker pool shut down");

  // Detach the old generation immediately. This lets a new initialization
  // start safely during the grace period and makes old exit events inert.
  poolGeneration++;
  slots = [];
  initialized = false;
  activePoolKey = null;
  gpuProviderFailure = null;
  initializationPromise = null;
  initializationKey = null;
  workerInitProgress.clear();
  for (const request of requestQueue) {
    request.reject(shutdownError);
  }
  requestQueue = [];

  // Let connected workers stop mid-batch before terminating old processes.
  for (const slot of oldSlots) {
    if (slot.timeoutId) {
      clearTimeout(slot.timeoutId);
      slot.timeoutId = null;
    }
    const reject = slot.pendingReject;
    slot.pendingResolve = null;
    slot.pendingReject = null;
    slot.status = "dead";
    reject?.(shutdownError);
    sendWorkerAbort(slot.process);
  }
  // Small grace period for abort messages to be processed
  const killAll = () => {
    for (const slot of oldSlots) {
      try {
        slot.process.kill();
      } catch {
        /* ignore */
      }
    }
  };
  // Give workers a brief chance to process abort, then kill
  setTimeout(killAll, 500);
}

/** Aggregate init progress across all workers (0-100). Returns 0 if no workers have reported yet. */
export function getPoolInitProgress(): number {
  if (slots.length === 0) {
    return 0;
  }
  let sum = 0;
  for (const slot of slots) {
    sum += workerInitProgress.get(slot.index) ?? 0;
  }
  return Math.round(sum / slots.length);
}

export function isPoolReady(): boolean {
  return (
    initialized && slots.some((s) => s.status === "idle" || s.status === "busy")
  );
}

export function getPoolHealth(): {
  alive: number;
  busy: number;
  idle: number;
  dead: number;
  queueLength: number;
} {
  return {
    alive: slots.filter((s) => s.status !== "dead").length,
    busy: slots.filter((s) => s.status === "busy").length,
    idle: slots.filter((s) => s.status === "idle").length,
    dead: slots.filter((s) => s.status === "dead").length,
    queueLength: requestQueue.length,
  };
}

export async function embedSingleImage(
  imagePath: string,
  mp: string
): Promise<number[]> {
  if (!initialized || slots.every((s) => s.status === "dead")) {
    await initWorkerPool(mp, poolUseGPU);
  }
  const results = await dispatchBatch([{ id: 0, path: imagePath }]);
  const result = results[0];
  if (result?.vector && result.vector.length > 0) {
    return result.vector;
  }
  throw new Error(result?.error || "Empty vector from pool");
}

/**
 * Embed all given photos using the persistent worker pool.
 * By default returns all results. Streaming consumes the vectors in bounded batches.
 */
export async function embedWithPool(
  photos: Array<{ id: number; path: string }>,
  onProgress?: (processed: number, total: number) => void,
  shouldCancel?: () => boolean,
  onBatchResults?: EmbedBatchResultCallback,
  stream = false
): Promise<EmbedResult[]> {
  if (!initialized) {
    throw new Error("Worker pool not initialized");
  }

  const total = photos.length;
  const aliveCount = slots.filter((s) => s.status !== "dead").length;
  const concurrency = Math.min(poolSize, aliveCount);
  if (concurrency < 1) {
    throw new Error("Worker pool has no live workers");
  }

  const inputs = new Map(photos.map((p) => [p.id, p]));
  const buffer =
    stream && onBatchResults
      ? new EmbeddingBuffer(workerAdapter?.image.dimensions ?? 768, (results) =>
          onBatchResults(
            results,
            results.flatMap((r) => inputs.get(r.id) ?? [])
          )
        )
      : undefined;
  const batchSize = Math.min(poolBatchSize, buffer?.capacity ?? poolBatchSize);
  const completed = new Set<number>();
  const reportPhoto = (id: number) => {
    if (completed.has(id)) {
      return;
    }
    completed.add(id);
    onProgress?.(Math.min(completed.size, total), total);
  };
  // 预切批次
  const stills: typeof photos = [];
  const gifs: typeof photos = [];
  const heifs: typeof photos = [];
  for (const photo of photos) {
    if (shouldCancel?.()) {
      return [];
    }
    if (GIF_EXTENSION.test(photo.path)) {
      gifs.push(photo);
    } else if (await isHeifInput(photo.path)) {
      heifs.push(photo);
    } else {
      stills.push(photo);
    }
  }
  const batchList: (typeof photos)[] = [];
  function appendGroup(items: typeof photos, size: number) {
    for (let i = 0; i < items.length; i += size) {
      batchList.push(items.slice(i, i + size));
    }
  }
  appendGroup(stills, batchSize);
  appendGroup(
    heifs,
    Math.max(
      1,
      Math.min(batchSize, 5, Math.ceil(heifs.length / concurrency / 2))
    )
  );
  const allResults: EmbedResult[] = [];
  let cursor = 0;
  let callbackChain = Promise.resolve();

  async function publishBatchResults(
    results: EmbedResult[],
    batch: Array<{ id: number; path: string }>
  ): Promise<void> {
    if (!onBatchResults) {
      return;
    }
    const next = callbackChain.then(() => onBatchResults(results, batch));
    callbackChain = next.then(
      () => undefined,
      () => undefined
    );
    await next;
  }

  let failed = false;
  const isStopped = () => failed || Boolean(shouldCancel?.());
  const recoverBatch = createEmbeddingBatchRecovery(
    isStopped,
    isEmbeddingProviderError,
    (attempt, error) =>
      console.warn(
        `[Pool] Batch retry attempt=${attempt}: ${getErrorMessage(error)}`
      )
  );

  async function publish(results: EmbedResult[], batch: typeof photos) {
    if (buffer) {
      buffer.push(results, batch.length);
    } else {
      allResults.push(...results);
      await publishBatchResults(results, batch);
    }
  }
  function stopFailedPool(error: unknown) {
    if (!isEmbeddingProviderError(error)) {
      shutdownPool();
    }
  }
  async function worker(): Promise<void> {
    try {
      while (cursor < batchList.length && !isStopped()) {
        const batch = batchList[cursor++];
        if (buffer) {
          await buffer.reserve(batch.length);
          if (isStopped()) {
            buffer.push([], batch.length);
            return;
          }
        }
        const results = await recoverBatch(batch, (part) =>
          dispatchBatch(part, reportPhoto, isStopped)
        );
        if (isStopped()) {
          buffer?.push([], batch.length);
          return;
        }
        await publish(results, batch);
        for (const photo of batch) {
          reportPhoto(photo.id);
        }
      }
    } catch (error) {
      failed = true;
      stopFailedPool(error);
      throw error;
    }
  }

  // 启动 poolSize 个并发调度 worker
  const workers = Array.from({ length: concurrency }, () => worker());
  try {
    await Promise.all(workers);
    if (gifs.length && !shouldCancel?.()) {
      cursor = 0;
      batchList.length = 0;
      appendGroup(gifs, batchSize);
      await worker();
    }
  } catch (error) {
    // A provider failure can happen while a previous batch's persistence
    // callback is still running. Wait for that callback before the caller
    // deletes partial vectors and starts the CPU retry.
    await callbackChain;
    if (buffer) {
      // A failed producer may have siblings blocked on capacity or IPC.
      // Retire this generation before the caller rolls back and switches provider.
      shutdownPool();
      try {
        await buffer.finish(true);
      } finally {
        await Promise.allSettled(workers);
      }
    }
    throw error;
  }
  await callbackChain;
  await buffer?.finish();

  return allResults;
}
