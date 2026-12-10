/**
 * Configurable image embedding worker.
 *
 * The parent sends a complete serialized adapter. This worker intentionally
 * has no model-specific dimensions, paths, output names, or preprocessing
 * constants of its own.
 */

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import sharp from "sharp";
import { processEmbeddingPhoto } from "./embedding-photo.mjs";
import { preprocessEmbeddingInputs } from "./image-preprocessing.mjs";
import { extractRawPreview } from "./raw-preview.mjs";

const require = createRequire(import.meta.url);
const sharpThreads = Math.max(
  1,
  Number.parseInt(process.env.AI_EMBED_SHARP_THREADS || "1", 10) || 1
);
sharp.concurrency(sharpThreads);

const RAW_EXTENSIONS = new Set([
  ".cr2",
  ".cr3",
  ".nef",
  ".nrw",
  ".arw",
  ".srf",
  ".sr2",
  ".dng",
  ".orf",
  ".rw2",
  ".raf",
  ".pef",
  ".rwl",
  ".3fr",
  ".raw",
]);

function isRawFile(filePath) {
  return RAW_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function validateAdapter(adapter) {
  if (!adapter || adapter.protocolVersion !== 1) {
    throw new Error("Unsupported or missing worker adapter protocol");
  }
  if (
    typeof adapter.adapterId !== "string" ||
    typeof adapter.fingerprint !== "string" ||
    typeof adapter.modelRoot !== "string" ||
    !adapter.image ||
    adapter.normalization !== "l2"
  ) {
    throw new Error("Invalid serialized worker adapter");
  }
  const image = adapter.image;
  if (
    typeof image.modelRelativePath !== "string" ||
    typeof image.inputName !== "string" ||
    typeof image.outputName !== "string" ||
    !Number.isInteger(image.dimensions) ||
    image.dimensions <= 0 ||
    !Number.isInteger(image.imageSize) ||
    image.imageSize <= 0 ||
    image.resizeFit !== "fill" ||
    image.colorMode !== "rgb" ||
    typeof image.preprocessingVersion !== "string" ||
    !image.preprocessingVersion.trim() ||
    image.resample !== "bicubic" ||
    !Number.isFinite(image.rescaleFactor) ||
    image.rescaleFactor <= 0 ||
    !Array.isArray(image.mean) ||
    !Array.isArray(image.std) ||
    image.mean.length !== 3 ||
    image.std.length !== 3 ||
    image.mean.some((value) => !Number.isFinite(value)) ||
    image.std.some((value) => !Number.isFinite(value) || value === 0)
  ) {
    throw new Error("Invalid image worker adapter configuration");
  }
  return adapter;
}

function resolveRelativeModelPath(root, relativePath) {
  const rootPath = path.resolve(root);
  const resolved = path.resolve(rootPath, relativePath);
  if (resolved !== rootPath && !resolved.startsWith(`${rootPath}${path.sep}`)) {
    throw new Error("Worker model path escapes model root");
  }
  return resolved;
}

let activeAdapter = null;
let ortSession = null;
let _ort = null;
let aborted = false;
let activeExecutionProvider = "cpu";
let cacheDir;

class RuntimeLoadError extends Error {}

function resolveOrtEntry() {
  try {
    return require.resolve("onnxruntime-node");
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") {
      throw error;
    }
    return require.resolve(
      path.resolve(
        import.meta.dirname,
        "..",
        "node_modules",
        "onnxruntime-node"
      )
    );
  }
}

function loadOrt() {
  if (_ort) {
    return _ort;
  }
  try {
    const entry = resolveOrtEntry();
    if (process.platform === "win32") {
      // Loading the binding without its DLL can pick up an incompatible ORT
      // from the Windows DLL search path and crash before JavaScript can catch it.
      const runtimeDll = path.resolve(
        path.dirname(entry),
        "..",
        "bin",
        "napi-v6",
        process.platform,
        process.arch,
        "onnxruntime.dll"
      );
      if (!existsSync(runtimeDll)) {
        throw new Error(
          "onnxruntime.dll is missing from the ONNX Runtime package"
        );
      }
    }
    _ort = require(entry);
  } catch (error) {
    throw new RuntimeLoadError(error.message, { cause: error });
  }
  return _ort;
}

async function handleInit(message) {
  cacheDir = message.cacheDir;
  activeAdapter = validateAdapter(message.adapter);
  const execution = message.execution ?? {
    provider: "cpu",
    intraOpNumThreads: 1,
  };
  const intraOpNumThreads = Math.max(
    1,
    Number.parseInt(String(execution.intraOpNumThreads || "1"), 10) || 1
  );
  const onnxPath = resolveRelativeModelPath(
    activeAdapter.modelRoot,
    activeAdapter.image.modelRelativePath
  );

  process.send?.({
    type: "init-progress",
    adapterId: activeAdapter.adapterId,
    fingerprint: activeAdapter.fingerprint,
    percent: 5,
    stage: "loading-runtime",
  });
  const { InferenceSession } = loadOrt();
  const useDirectML = execution.provider === "directml";
  activeExecutionProvider = useDirectML ? "directml" : "cpu";
  const executionProviders = useDirectML ? ["dml"] : ["cpu"];
  process.send?.({
    type: "init-progress",
    adapterId: activeAdapter.adapterId,
    fingerprint: activeAdapter.fingerprint,
    percent: 20,
    stage: "creating-session",
  });
  ortSession = await InferenceSession.create(onnxPath, {
    executionProviders,
    logSeverityLevel: 3,
    graphOptimizationLevel: useDirectML ? "basic" : "all",
    ...(useDirectML
      ? { enableMemPattern: false }
      : { enableCpuMemArena: true }),
    executionMode: "sequential",
    interOpNumThreads: 1,
    intraOpNumThreads: useDirectML ? 1 : intraOpNumThreads,
  });
  process.send?.({
    type: "init-progress",
    adapterId: activeAdapter.adapterId,
    fingerprint: activeAdapter.fingerprint,
    percent: 100,
    stage: "ready",
  });
  process.send?.({
    type: "ready",
    adapterId: activeAdapter.adapterId,
    fingerprint: activeAdapter.fingerprint,
    provider: activeExecutionProvider,
  });
}

function normalizeVector(rawVector) {
  if (
    !Array.isArray(rawVector) ||
    rawVector.length !== activeAdapter.image.dimensions ||
    rawVector.some((value) => !Number.isFinite(value))
  ) {
    throw new Error(
      `Invalid image vector: expected ${activeAdapter.image.dimensions} finite values`
    );
  }
  const norm = Math.sqrt(
    rawVector.reduce((sum, value) => sum + value * value, 0)
  );
  const vector = rawVector.map((value) => value / (norm || 1));
  if (vector.some((value) => !Number.isFinite(value))) {
    throw new Error("Image vector normalization produced non-finite values");
  }
  return vector;
}

async function handleEmbed(message) {
  const photos = Array.isArray(message.photos) ? message.photos : [];
  if (!(ortSession && activeAdapter)) {
    process.send?.({
      type: "result",
      requestId: message.requestId,
      adapterId: activeAdapter?.adapterId,
      fingerprint: activeAdapter?.fingerprint,
      results: photos.map((photo) => ({
        id: photo.id,
        error: "Model not initialized",
        stage: "model",
        errorCode: "MODEL_NOT_INITIALIZED",
      })),
    });
    return;
  }

  const ort = loadOrt();
  const results = [];
  let providerError = null;
  const batchStarted = performance.now();
  const timings = { prepareMs: 0, inferenceMs: 0, cacheHits: 0 };
  const identity = {
    requestId: message.requestId,
    adapterId: activeAdapter.adapterId,
    fingerprint: activeAdapter.fingerprint,
  };
  for (const photo of photos) {
    if (aborted) {
      break;
    }
    const result = await processEmbeddingPhoto(photo.id, {
      provider: activeExecutionProvider,
      prepare: async () => {
        process.send?.({
          type: "photo-stage",
          ...identity,
          id: photo.id,
          stage: "decode",
        });
        const started = performance.now();
        let imageInput = photo.path;
        if (isRawFile(photo.path)) {
          imageInput = extractRawPreview(photo.path) || photo.path;
        }
        const prepared = await preprocessEmbeddingInputs(
          imageInput,
          activeAdapter.image,
          {
            cacheDir,
            onTimings: (detail) => {
              if (detail.cacheHit) {
                timings.cacheHits++;
              }
              for (const [key, value] of Object.entries(detail)) {
                if (typeof value === "number") {
                  timings[key] = (timings[key] ?? 0) + value;
                }
              }
            },
          }
        );
        timings.prepareMs += performance.now() - started;
        return prepared;
      },
      infer: async (inputs) => {
        const vectors = [];
        for (const input of inputs) {
          if (aborted) {
            break;
          }
          vectors.push(normalizeVector(await inferFrame(input)));
        }
        const midpoint = vectors[Math.floor(vectors.length / 2)];
        if (!midpoint) {
          throw new Error("Embedding interrupted");
        }
        const sum = midpoint.map((_, index) =>
          vectors.reduce((total, vector) => total + vector[index], 0)
        );
        return Math.hypot(...sum) > 1e-6 ? sum : midpoint;
      },
      normalize: normalizeVector,
    });
    async function inferFrame(floatData) {
      process.send?.({
        type: "photo-stage",
        ...identity,
        id: photo.id,
        stage: "inference",
      });
      const started = performance.now();
      const image = activeAdapter.image;
      const pixelValues = new ort.Tensor("float32", floatData, [
        1,
        3,
        image.imageSize,
        image.imageSize,
      ]);
      try {
        const output = await ortSession.run({
          [image.inputName]: pixelValues,
        });
        try {
          const embedding = output[image.outputName];
          if (!embedding) {
            throw new Error(`Output "${image.outputName}" missing`);
          }
          return Array.from(embedding.data);
        } finally {
          for (const value of Object.values(output)) {
            value?.dispose?.();
          }
        }
      } finally {
        timings.inferenceMs += performance.now() - started;
        pixelValues.dispose?.();
      }
    }
    if (aborted) {
      break;
    }
    if (result.providerError) {
      providerError = result.error;
      break;
    }
    results.push(result);
    process.send?.({
      type: "photo-progress",
      completedAt: Date.now(),
      ...identity,
      id: photo.id,
      stage: result.stage ?? "complete",
    });
  }

  if (providerError) {
    process.send?.({
      type: "provider-error",
      requestId: message.requestId,
      adapterId: activeAdapter.adapterId,
      fingerprint: activeAdapter.fingerprint,
      error: providerError,
      provider: activeExecutionProvider,
    });
    return;
  }

  process.send?.({
    type: "result",
    requestId: message.requestId,
    timings: { ...timings, totalMs: performance.now() - batchStarted },
    adapterId: activeAdapter.adapterId,
    fingerprint: activeAdapter.fingerprint,
    results,
  });
}

process.on("message", async (message) => {
  try {
    if (message?.type === "init") {
      await handleInit(message);
    } else if (message?.type === "embed") {
      aborted = false;
      await handleEmbed(message);
    } else if (message?.type === "abort") {
      aborted = true;
    } else if (message?.type === "shutdown") {
      process.exit(0);
    }
  } catch (error) {
    const messageText = error instanceof Error ? error.message : String(error);
    if (message?.type === "embed") {
      process.send?.({
        type: "result",
        requestId: message.requestId,
        adapterId: activeAdapter?.adapterId,
        fingerprint: activeAdapter?.fingerprint,
        results: (message.photos || []).map((photo) => ({
          id: photo.id,
          error: messageText,
        })),
      });
    } else if (message?.type === "init") {
      process.send?.({
        type: "init-error",
        error: messageText,
        stage:
          error instanceof RuntimeLoadError
            ? "loading-runtime"
            : "initializing",
      });
    }
  }
});
