import type { ChildProcess } from "node:child_process";
import {
  EmbeddingDecoderCrash,
  type EmbedWorkerResult,
  embeddingWorkerError,
  isEmbeddingMemoryError,
} from "./worker-failure";

interface WorkerMessage {
  adapterId?: string;
  error?: string;
  file?: string;
  fingerprint?: string;
  loaded?: number;
  percent?: number;
  results?: EmbedWorkerResult[];
  stage?: string;
  total?: number;
  type?: string;
}

interface Options {
  adapterId: string;
  cacheDir: string;
  fingerprint: string;
  init: object;
  log: (message: string) => void;
  onProgress: (message: WorkerMessage) => void;
  photos: Array<{ id: number; path: string }>;
  shouldStop: () => boolean;
  timeoutMs: number;
}

const SHUTDOWN_GRACE_MS = 250;

/** Resolve only after close, including when the worker reports a result or init error. */
export function runTemporaryEmbedWorker(
  child: ChildProcess,
  options: Options
): Promise<EmbedWorkerResult[]> {
  return new Promise((resolve, reject) => {
    let stderr = "";
    let stage = "initializing";
    let outcome:
      | { error: Error }
      | { results: EmbedWorkerResult[] }
      | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;

    function finish(result: NonNullable<typeof outcome>) {
      if (outcome) {
        return;
      }
      outcome = result;
      clearTimeout(timeout);
      clearInterval(stopCheck);
      if (child.connected) {
        child.send({ type: "shutdown" }, () => undefined);
      }
      killTimer = setTimeout(() => {
        options.log(`[Batch Worker] forcing shutdown stage=${stage}`);
        child.kill("SIGKILL");
        closeTimer = setTimeout(() => {
          reject(
            embeddingWorkerError("Temporary embedding worker did not close")
          );
        }, 2000);
      }, SHUTDOWN_GRACE_MS);
    }

    const timeout = setTimeout(() => {
      finish({ error: embeddingWorkerError(`Worker timed out: ${stderr}`) });
    }, options.timeoutMs);
    const stopCheck = setInterval(() => {
      if (options.shouldStop()) {
        finish({ results: [] });
      }
    }, 50);

    function send(message: object) {
      child.send(message, (error) => {
        if (error) {
          finish({ error: embeddingWorkerError(error.message) });
        }
      });
    }

    child.stderr?.on("data", (data: Buffer) => {
      stderr = (stderr + data.toString()).slice(-4096);
    });
    child.on("error", (error) => {
      finish({ error: embeddingWorkerError(error.message) });
    });
    child.once("close", (code, signal) => {
      clearTimeout(timeout);
      clearInterval(stopCheck);
      clearTimeout(killTimer);
      clearTimeout(closeTimer);
      options.log(
        `[Batch Worker] closed stage=${stage} code=${code} signal=${signal}`
      );
      if (outcome) {
        if ("error" in outcome) {
          reject(outcome.error);
        } else {
          resolve(outcome.results);
        }
        return;
      }
      const message = `Worker exited unexpectedly (code ${code}): ${stderr.slice(-500)}`;
      if (isEmbeddingMemoryError(message) || stage === "initializing") {
        reject(embeddingWorkerError(message));
      } else if (stage === "decode") {
        reject(new EmbeddingDecoderCrash(message));
      } else {
        reject(new Error(message));
      }
    });

    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Protocol messages drive one worker's lifecycle.
    child.on("message", (raw: unknown) => {
      if (outcome || !raw || typeof raw !== "object") {
        return;
      }
      if (options.shouldStop()) {
        finish({ results: [] });
        return;
      }
      const message: WorkerMessage = raw;
      const matchesAdapter =
        message.adapterId === options.adapterId &&
        message.fingerprint === options.fingerprint;
      switch (message.type) {
        case "init-progress":
          options.onProgress(message);
          break;
        case "init-error":
          finish({
            error: embeddingWorkerError(
              message.error ?? "Worker initialization failed",
              message.stage === "loading-runtime" ? "runtime" : "worker"
            ),
          });
          break;
        case "ready":
          if (matchesAdapter && stage === "initializing") {
            stage = "processing";
            send({ type: "embed", photos: options.photos });
            break;
          }
          finish({
            error: embeddingWorkerError("Invalid worker ready message"),
          });
          break;
        case "photo-stage":
          if (matchesAdapter) {
            stage = message.stage ?? "processing";
          }
          break;
        case "photo-progress":
          stage = "processing";
          break;
        case "result":
          if (matchesAdapter && Array.isArray(message.results)) {
            finish({ results: message.results });
          } else {
            finish({ error: embeddingWorkerError("Invalid worker result") });
          }
          break;
        case "provider-error":
          finish({
            error: embeddingWorkerError(
              message.error ?? "Embedding provider failed"
            ),
          });
          break;
        default:
          finish({ error: embeddingWorkerError("Unknown worker message") });
      }
    });
    send({ type: "init", ...options.init, cacheDir: options.cacheDir });
  });
}
