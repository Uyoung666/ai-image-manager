import { fork } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { app } from "electron";
import { captureWorkerOutput } from "@/services/diagnostics/worker-output";
import {
  type EmbeddingExecutionProvider,
  EmbeddingProviderError,
  resolveEmbeddingExecutionProvider,
} from "@/services/embed-worker-pool";
import type { RewrittenQuery } from "@/services/query-rewrite";
import {
  checkSearch,
  measureSearch,
  recordSearchDuration,
  type SearchExecution,
  waitForSearch,
} from "@/services/search-control";
import { traceSearchQuality } from "@/services/search-quality-trace";
import { getVectorSearchRevision } from "@/services/search-revision";
import { getSetting } from "@/services/settings-manager";
import { trackChildProcess } from "@/services/tracked-child-processes";
import { WORKER_TIMEOUT } from "./constants";
import {
  getActiveEmbeddingModel,
  getActiveEmbeddingWorkerAdapter,
  getSemanticPolicyVersion,
} from "./model-config";
import {
  getActiveEmbeddingFingerprint,
  isVectorCompatibilitySearchable,
  resolveRuntimeVectorCompatibility,
  type VectorCompatibility,
} from "./model-fingerprint";
import { ensureLocalModel, loadModel } from "./model-loader";
import { currentLanceRows, lancePhotoRevisionFilter } from "./photo-version";
import {
  applyNegativeSemanticPenalty,
  filterCosineSearchResults,
  fuseRankedSearchEvidence,
  isValidEmbeddingVector,
  selectRelevantSemanticResults,
} from "./scoring";
import {
  getActiveSearchSensitivity,
  getSensitivityMultiplier,
  type SearchSensitivity,
} from "./search-sensitivity";
import {
  getSemanticQueryPlan,
  getSemanticQueryPlanFingerprint,
  prepareSemanticQueryPlan,
  SEMANTIC_QUERY_PLAN_VERSION,
  type SemanticQueryPlan,
  semanticQueryPlanCacheKey,
} from "./semantic-query-plan";
import {
  _localModelPath,
  embeddingModel,
  getActiveEmbeddingRuntime,
  photoTable,
  setLocalModelPath,
} from "./state";
import {
  getActiveThresholdProfile,
  getSemanticSearchThresholdIdentity,
} from "./threshold-profile";
import {
  getTranslationModelVersion,
  warmupTranslationWorker,
} from "./translation-worker-client";
import {
  getPhotoVectors,
  initVectorDB,
  withVectorDbOperation,
} from "./vector-db";

export interface SemanticSearchOptions extends SearchExecution {
  allowedPhotoIds?: number[];
  candidateDepth?: number;
  onCandidates?: (result: SemanticTextSearchResult) => void;
  plan?: SemanticQueryPlan;
  rewritten?: RewrittenQuery;
  /** A revision-bound key for the exact allowedPhotoIds scope. */
  scopeKey?: string;
  sourceRevision?: string;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface ArrayLikeVector {
  toArray: () => ArrayLike<number>;
}

function isArrayLikeVector(value: unknown): value is ArrayLikeVector {
  return (
    typeof value === "object" &&
    value !== null &&
    "toArray" in value &&
    typeof value.toArray === "function"
  );
}

function findWorkerScript(): string {
  if (app.isPackaged) {
    const unpacked = path.join(
      process.resourcesPath,
      "app.asar.unpacked",
      "scripts",
      "embed-worker.mjs"
    );
    if (fs.existsSync(unpacked)) {
      return unpacked;
    }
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

function embedImageInWorkerWithProvider(
  imagePath: string,
  modelPath: string,
  provider: EmbeddingExecutionProvider
): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const adapter = getActiveEmbeddingWorkerAdapter(modelPath);
    const workerScript = findWorkerScript();
    console.log(`[AI] Starting one-shot image worker provider=${provider}`);
    const child = trackChildProcess(
      fork(workerScript, [], {
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        timeout: WORKER_TIMEOUT,
      })
    );
    captureWorkerOutput(child, "search-worker");

    let stderr = "";
    let resolved = false;

    const timeout = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        child.kill();
        reject(new Error("Image embed worker timed out"));
      }
    }, WORKER_TIMEOUT);

    child.stderr?.on("data", (data: Buffer) => {
      stderr += data.toString();
    });

    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Worker result handling synchronizes protocol validation, timeout settlement, and vector resolution.
    child.on("message", (rawMessage: unknown) => {
      if (typeof rawMessage !== "object" || rawMessage === null) {
        return;
      }
      const msg = rawMessage as {
        adapterId?: string;
        error?: string;
        fingerprint?: string;
        results?: Array<{ error?: string; vector?: number[] }>;
        provider?: EmbeddingExecutionProvider;
        type?: string;
      };
      if (msg.type === "ready") {
        if (msg.provider && msg.provider !== provider) {
          resolved = true;
          clearTimeout(timeout);
          child.kill();
          reject(
            new EmbeddingProviderError(
              `Image worker selected ${msg.provider} instead of ${provider}`
            )
          );
          return;
        }
        child.send({
          type: "embed",
          photos: [{ id: 1, path: imagePath }],
        });
      } else if (msg.type === "init-error" && !resolved) {
        resolved = true;
        clearTimeout(timeout);
        child.kill();
        reject(new Error(msg.error || "Image embed worker init failed"));
      } else if (msg.type === "provider-error" && !resolved) {
        resolved = true;
        clearTimeout(timeout);
        child.kill();
        reject(
          new EmbeddingProviderError(
            msg.error || "DirectML image embedding failed"
          )
        );
      } else if (msg.type === "result" && !resolved) {
        resolved = true;
        clearTimeout(timeout);
        child.kill();
        if (
          msg.adapterId !== undefined &&
          (msg.adapterId !== adapter.adapterId ||
            msg.fingerprint !== adapter.fingerprint)
        ) {
          reject(new Error("Stale image embedding worker result discarded"));
          return;
        }
        const result = msg.results?.[0];
        if (result?.vector && result.vector.length > 0) {
          resolve(result.vector);
        } else {
          reject(
            new Error(
              `Image embedding failed: ${result?.error || "empty vector"}`
            )
          );
        }
      }
    });

    child.on("close", (code) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timeout);
        reject(
          new Error(
            `Image embed worker exited with code ${code}: ${stderr.slice(-300)}`
          )
        );
      }
    });

    child.on("error", (err) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timeout);
        reject(err);
      }
    });

    child.send({
      type: "init",
      adapter,
      execution: { provider, intraOpNumThreads: 1 },
    });
  });
}

export async function embedImageInWorker(
  imagePath: string,
  modelPath: string
): Promise<number[]> {
  const useGPU = getSetting("gpu.enabled") === "true";
  const provider = await resolveEmbeddingExecutionProvider(modelPath, useGPU);
  try {
    return await embedImageInWorkerWithProvider(imagePath, modelPath, provider);
  } catch (error) {
    if (provider !== "directml") {
      throw error;
    }
    console.warn(
      `[AI] One-shot DirectML image worker failed; retrying on CPU: ${getErrorMessage(error)}`
    );
    return embedImageInWorkerWithProvider(imagePath, modelPath, "cpu");
  }
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Brute-force fallback keeps pagination, vector normalization, scoring, and safety limits in one path.
async function fallbackSearch(
  queryVector: number[],
  limit: number,
  maxDistance = 0.75,
  knownRowCount?: number,
  options?: SemanticSearchOptions
): Promise<Array<{ photoId: number; similarity: number }>> {
  if (!photoTable) {
    return [];
  }
  const model = getActiveEmbeddingModel();
  if (!isValidEmbeddingVector(queryVector, model)) {
    console.error(
      `[AI] fallbackSearch rejected invalid ${model.displayName} query vector: expected=${model.vectorDimensions} actual=${queryVector.length}`
    );
    return [];
  }

  const rowCount = knownRowCount ?? (await photoTable.countRows());

  console.log(
    `[AI] Library (${rowCount} rows), attempting paginated brute-force`
  );
  const PAGE_SIZE = 500;
  const MAX_PAGES = Math.ceil(rowCount / PAGE_SIZE);
  const allScored: Array<{
    photoId: number;
    distance: number;
    photo_id: number;
    content_revision: number;
  }> = [];
  const filter = lancePhotoRevisionFilter(
    "embedding",
    options?.allowedPhotoIds
  );

  for (let page = 0; page < MAX_PAGES; page++) {
    checkSearch(options);
    let query = photoTable.query();
    if (filter) {
      query = query.where(filter);
    }
    const rows = await query
      .limit(PAGE_SIZE)
      .offset(page * PAGE_SIZE)
      .toArray();

    if (rows.length === 0) {
      break;
    }

    for (const row of currentLanceRows(
      rows as Record<string, unknown>[],
      "embedding"
    )) {
      const rawVec = row.vector;
      if (!rawVec) {
        continue;
      }
      let vec: Float32Array | null = null;
      if (rawVec instanceof Float32Array) {
        vec = rawVec;
      } else if (Array.isArray(rawVec)) {
        vec = new Float32Array(rawVec as number[]);
      } else if (isArrayLikeVector(rawVec)) {
        vec = new Float32Array(rawVec.toArray());
      } else if (ArrayBuffer.isView(rawVec)) {
        const view = rawVec as ArrayBufferView & { length?: number };
        vec = new Float32Array(
          view.buffer,
          view.byteOffset,
          view.length ?? view.byteLength
        );
      }
      const vectorDimensions = getActiveEmbeddingModel().vectorDimensions;
      if (vec && vec.length === vectorDimensions) {
        const photoId = row.photo_id as number;
        let dot = 0;
        let normQ = 0;
        let normV = 0;
        for (let i = 0; i < vectorDimensions; i++) {
          dot += queryVector[i] * vec[i];
          normQ += queryVector[i] * queryVector[i];
          normV += vec[i] * vec[i];
        }
        const norm = Math.sqrt(normQ) * Math.sqrt(normV);
        const cosDist = norm > 0 ? 1 - dot / norm : 1;
        allScored.push({
          photoId,
          distance: cosDist,
          photo_id: photoId,
          content_revision: Number(row.content_revision ?? 0),
        });
      }
    }
    allScored.sort((a, b) => a.distance - b.distance);
    const seen = new Set<number>();
    let retained = 0;
    for (const score of allScored) {
      if (retained >= limit) {
        break;
      }
      if (seen.has(score.photoId)) {
        continue;
      }
      seen.add(score.photoId);
      allScored[retained++] = score;
    }
    allScored.length = retained;
  }

  return currentLanceRows(allScored, "embedding")
    .filter((r) => r.distance <= maxDistance)
    .slice(0, limit)
    .map((r) => ({
      photoId: r.photoId,
      similarity: Math.round(Math.max(0, 1 - r.distance) * 10_000) / 10_000,
    }));
}

interface SearchTimings {
  embedMs: number;
  vectorMs: number;
}

export interface RankedSemanticSearchResult {
  photoId: number;
  primarySimilarity: number;
  rankScore: number;
  similarity: number;
  supportingGroups: string[];
}

async function searchVector(
  queryVector: number[],
  limit: number,
  maxCosineDistance: number,
  rowCount: number,
  options?: SemanticSearchOptions
): Promise<Array<{ photoId: number; similarity: number }>> {
  if (!photoTable) {
    return [];
  }
  const model = getActiveEmbeddingModel();
  if (!isValidEmbeddingVector(queryVector, model)) {
    console.error(
      `[AI] searchVector rejected invalid ${model.displayName} query vector: expected=${model.vectorDimensions} actual=${queryVector.length}`
    );
    return [];
  }
  const adaptiveRefine = Math.min(
    10,
    Math.max(3, Math.ceil(100 / Math.sqrt(Math.max(rowCount, 1))))
  );

  let rawResults: Record<string, unknown>[] = [];
  let vectorFailed = false;
  const queryLimit = Math.min(Math.max(limit, 1), Math.max(rowCount, 1));
  try {
    checkSearch(options);
    let vq = photoTable
      .vectorSearch(queryVector)
      .distanceType("cosine")
      .refineFactor(adaptiveRefine)
      .limit(queryLimit);
    const filter = lancePhotoRevisionFilter(
      "embedding",
      options?.allowedPhotoIds
    );
    if (filter) {
      vq = vq.where(filter);
    }
    if (limit >= rowCount && vq.bypassVectorIndex) {
      vq = vq.bypassVectorIndex();
    }
    if (vq.select) {
      vq = vq.select(["photo_id", "content_revision"]);
    }
    rawResults = (await vq.toArray()) as Record<string, unknown>[];
    checkSearch(options);
  } catch (err: unknown) {
    checkSearch(options);
    vectorFailed = true;
    console.error("[AI] vectorSearch failed:", getErrorMessage(err));
  }

  if (rawResults.length === 0) {
    if (options?.allowedPhotoIds && !vectorFailed) {
      return [];
    }
    return fallbackSearch(
      queryVector,
      limit,
      maxCosineDistance,
      rowCount,
      options
    );
  }

  const filtered = filterCosineSearchResults(
    currentLanceRows(rawResults, "embedding").map((result) => ({
      distance: result._distance as number,
      photoId: result.photo_id as number,
    })),
    maxCosineDistance,
    limit
  );

  if (filtered.length === 0) {
    const nearestDistance = rawResults[0]?._distance as number | undefined;
    console.log(
      `[AI] All ${rawResults.length} ${model.displayName} results above distance threshold ${maxCosineDistance}; nearest=${nearestDistance?.toFixed(4) ?? "n/a"}`
    );
    return [];
  }

  return filtered;
}

interface EmbeddingCacheEntry {
  timestamp: number;
  vector: number[];
}

const textEmbeddingCache = new Map<string, EmbeddingCacheEntry>();
const pendingTextEmbeddings = new Map<string, Promise<number[]>>();
const EMBEDDING_CACHE_TTL = 10 * 60 * 1000;
const MAX_EMBEDDING_CACHE = 100;
let embeddingCacheModel: typeof embeddingModel = null;

function getCachedEmbedding(text: string): number[] | null {
  const key = JSON.stringify({
    embeddingFingerprint: getActiveEmbeddingFingerprint(),
    text,
  });
  const entry = textEmbeddingCache.get(key);
  if (!entry) {
    return null;
  }
  if (Date.now() - entry.timestamp > EMBEDDING_CACHE_TTL) {
    textEmbeddingCache.delete(key);
    return null;
  }
  textEmbeddingCache.delete(key);
  textEmbeddingCache.set(key, entry);
  return entry.vector;
}

function setCachedEmbedding(text: string, vector: number[]): void {
  const key = JSON.stringify({
    embeddingFingerprint: getActiveEmbeddingFingerprint(),
    text,
  });
  if (textEmbeddingCache.size >= MAX_EMBEDDING_CACHE) {
    const lru = textEmbeddingCache.keys().next().value;
    if (lru !== undefined) {
      textEmbeddingCache.delete(lru);
    }
  }
  textEmbeddingCache.delete(key);
  textEmbeddingCache.set(key, { timestamp: Date.now(), vector });
}

function assertCurrentTextModel(
  instance: typeof embeddingModel,
  fingerprint: string
): void {
  if (
    embeddingModel !== instance ||
    getActiveEmbeddingFingerprint() !== fingerprint
  ) {
    throw new Error("Stale text embedding result discarded");
  }
}

async function embedSearchTexts(
  texts: string[],
  timings: SearchTimings
): Promise<number[][]> {
  if (!embeddingModel) {
    return [];
  }
  const modelInstance = embeddingModel;
  const modelFingerprint = getActiveEmbeddingFingerprint();
  if (embeddingCacheModel !== embeddingModel) {
    textEmbeddingCache.clear();
    pendingTextEmbeddings.clear();
    embeddingCacheModel = embeddingModel;
  }

  const vectors: Array<number[] | null> = texts.map((text) =>
    getCachedEmbedding(text)
  );
  const missing = texts
    .map((text, index) => ({ index, text }))
    .filter(({ index }) => vectors[index] === null);

  if (missing.length > 0) {
    const startedAt = Date.now();
    const generated = await Promise.all(
      missing.map(({ text }) => {
        const textKey = JSON.stringify({
          embeddingFingerprint: modelFingerprint,
          text,
        });
        const pending = pendingTextEmbeddings.get(textKey);
        if (pending) {
          return pending;
        }
        // Quantized text inference can depend on other rows in the batch.
        // A fixed single-text batch keeps scores independent of cache history.
        const generationTask = (async () => {
          const batch = modelInstance.embedTexts
            ? await modelInstance.embedTexts([text])
            : [await modelInstance.embedText(text)];
          assertCurrentTextModel(modelInstance, modelFingerprint);
          const model = getActiveEmbeddingModel();
          const vector = batch[0];
          if (
            batch.length !== 1 ||
            !vector ||
            !isValidEmbeddingVector(vector, model) ||
            !vector.some((value) => value !== 0)
          ) {
            throw new Error(
              `${model.displayName} 文本向量无效: expected=${model.vectorDimensions} actual=${vector?.length ?? 0}`
            );
          }
          setCachedEmbedding(text, vector);
          return vector;
        })();
        pendingTextEmbeddings.set(textKey, generationTask);
        // A cancelled subscriber does not cancel this shared encoding task.
        const cleanup = () => {
          if (pendingTextEmbeddings.get(textKey) === generationTask) {
            pendingTextEmbeddings.delete(textKey);
          }
        };
        generationTask.then(cleanup, cleanup);
        return generationTask;
      })
    );
    timings.embedMs += Date.now() - startedAt;
    assertCurrentTextModel(modelInstance, modelFingerprint);
    for (let index = 0; index < missing.length; index++) {
      const item = missing[index];
      const vector = generated[index];
      vectors[item.index] = vector;
    }
  }

  traceSearchQuality("text-encoding", () => ({
    texts,
    vectors,
    batchSize: 1,
    cacheHits: texts.map(
      (_, index) => !missing.some((item) => item.index === index)
    ),
    fingerprint: modelFingerprint,
  }));
  return vectors.filter((vector): vector is number[] => vector !== null);
}

interface MultiPromptSearchResult {
  candidateDepth: number;
  candidateMinimum: number;
  consensusCutoff: number;
  cutoffReason: string;
  finalCutoff: number;
  hasMore: boolean;
  promptGroupCount: number;
  rejectedWeak: number;
  results: RankedSemanticSearchResult[];
  strongAccepted: number;
  strongCutoff: number;
  supportCandidates: RankedSemanticSearchResult[];
  supportCutoff: number;
  supportedAccepted: number;
  topSimilarity: number;
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Bounded multi-prompt recall tracks scope, exact candidate scoring and relevance together.
async function multiPromptSearch(
  plan: SemanticQueryPlan,
  limit: number,
  timings: SearchTimings = { embedMs: 0, vectorMs: 0 },
  sensitivity: SearchSensitivity = "standard",
  options?: SemanticSearchOptions,
  preparedVectors?: number[][]
): Promise<MultiPromptSearchResult> {
  if (!(embeddingModel && photoTable) || plan.prompts.length === 0) {
    return {
      candidateMinimum: 0,
      candidateDepth: 0,
      consensusCutoff: 0,
      cutoffReason: "no-prompts",
      finalCutoff: 0,
      hasMore: false,
      promptGroupCount: 0,
      rejectedWeak: 0,
      results: [],
      supportCandidates: [],
      supportCutoff: 0,
      strongAccepted: 0,
      strongCutoff: 0,
      supportedAccepted: 0,
      topSimilarity: 0,
    };
  }

  const allTexts = [
    ...plan.prompts.map((prompt) => prompt.text),
    ...plan.negativePrompts,
  ];
  const vectors =
    preparedVectors ?? (await embedSearchTexts(allTexts, timings));
  const positiveVectors = vectors.slice(0, plan.prompts.length);
  const negativeVectors = vectors.slice(plan.prompts.length);
  const rowCount =
    options?.allowedPhotoIds?.length ?? (await photoTable.countRows());
  const model = getActiveEmbeddingModel();
  const evidenceGroups = plan.prompts.map((prompt) => prompt.evidenceGroup);
  const promptGroupCount = new Set(evidenceGroups).size;
  const primaryPromptIndex = Math.max(
    0,
    plan.prompts.findIndex((prompt) => prompt.role === "primary")
  );
  // 灵敏度同时缩放 ANN 候选预过滤阈值——否则 relaxed 档在召回层就丢掉弱匹配。
  const s = getSensitivityMultiplier(sensitivity);
  const thresholdProfile = getActiveThresholdProfile();
  const candidateMinimum =
    thresholdProfile.calibrationStatus === "uncalibrated"
      ? -1
      : Math.max(
          0.005,
          thresholdProfile.semanticSearch.candidateMinimumSimilarity * s
        );
  const candidateMaxDistance = 1 - candidateMinimum;
  let candidateDepth = Math.min(
    rowCount,
    Math.max(200, options?.candidateDepth ?? 200)
  );

  while (candidateDepth > 0) {
    checkSearch(options);
    const vectorStartedAt = Date.now();
    const resultSets = await measureSearch(options, "vectorMs", () =>
      Promise.all(
        positiveVectors.map((vector) =>
          searchVector(
            vector,
            candidateDepth,
            candidateMaxDistance,
            rowCount,
            options
          )
        )
      )
    );
    const fusionStarted = performance.now();
    traceSearchQuality("candidate-recall", () => ({
      plan,
      resultSets,
      candidateDepth,
      candidateMinimum,
      rowCount,
    }));
    const fused = fuseRankedSearchEvidence(
      resultSets,
      rowCount,
      plan.prompts.map((prompt) => prompt.weight),
      evidenceGroups,
      primaryPromptIndex
    );
    // Auxiliary ANN recall must be scored against the whole query, and
    // negatives must cover every positive candidate, not only a negative top-K.
    const primaryIds = new Set(
      resultSets[primaryPromptIndex]?.map((row) => row.photoId)
    );
    const needsPrimary = fused.filter(
      (result) => !primaryIds.has(result.photoId)
    );
    const scoreIds =
      negativeVectors.length > 0
        ? fused.map((result) => result.photoId)
        : needsPrimary.map((result) => result.photoId);
    const candidatesById = new Map(
      fused.map((result) => [result.photoId, result])
    );
    const missingScoreIds = new Set<number>();
    const negativeResultSets: Array<
      Array<{ photoId: number; similarity: number }>
    > = negativeVectors.map(() => []);
    recordSearchDuration(options, "rankingMs", fusionStarted);
    const cosine = (left: number[], right: number[]): number => {
      let dot = 0;
      let a = 0;
      let b = 0;
      for (let i = 0; i < left.length; i++) {
        dot += left[i] * right[i];
        a += left[i] ** 2;
        b += right[i] ** 2;
      }
      return a > 0 && b > 0 ? dot / Math.sqrt(a * b) : 0;
    };
    for (let start = 0; start < scoreIds.length; start += 500) {
      checkSearch(options);
      const batchIds = scoreIds.slice(start, start + 500);
      const batch = await measureSearch(options, "vectorMs", () =>
        getPhotoVectors(batchIds, true)
      );
      const batchScoringStarted = performance.now();
      for (const id of batchIds) {
        const vector = batch.get(id);
        const result = candidatesById.get(id);
        if (
          !(
            result &&
            vector &&
            isValidEmbeddingVector(vector, model) &&
            vector.some((value) => value !== 0)
          )
        ) {
          missingScoreIds.add(id);
          continue;
        }
        if (!primaryIds.has(id)) {
          result.primarySimilarity =
            Math.round(
              cosine(positiveVectors[primaryPromptIndex], vector) * 10_000
            ) / 10_000;
        }
        for (let index = 0; index < negativeVectors.length; index++) {
          negativeResultSets[index].push({
            photoId: id,
            similarity: Math.max(0, cosine(negativeVectors[index], vector)),
          });
        }
      }
      recordSearchDuration(options, "rankingMs", batchScoringStarted);
    }
    const scoringStarted = performance.now();
    // Similarity exposed to hybrid ranking and the UI describes the whole query.
    // Auxiliary evidence still contributes its existing reciprocal-rank weight.
    for (const result of fused) {
      result.similarity = result.primarySimilarity;
    }
    for (const resultSet of negativeResultSets) {
      resultSet.sort((left, right) => right.similarity - left.similarity);
    }
    timings.vectorMs += Date.now() - vectorStartedAt;
    traceSearchQuality("primary-and-negative-scores", () => ({
      fused,
      negativeResultSets,
      missingScoreIds: [...missingScoreIds],
    }));
    const penalized = applyNegativeSemanticPenalty(
      fused.filter((result) => !missingScoreIds.has(result.photoId)),
      negativeResultSets,
      rowCount
    );
    const selection = selectRelevantSemanticResults(
      penalized,
      model,
      promptGroupCount,
      rowCount,
      {
        candidateTails: resultSets.map((results, index) => ({
          evidenceGroup: evidenceGroups[index],
          similarity: results.at(-1)?.similarity ?? 0,
        })),
        intent: plan.intent,
        concreteObjectQuery: plan.concreteObjectQuery,
        primaryScores: resultSets[primaryPromptIndex]?.map(
          ({ similarity }) => similarity
        ),
        promptGroupCount,
        sensitivity: s,
      }
    );
    const exhausted = candidateDepth >= rowCount;
    traceSearchQuality("semantic-selection", () => ({
      penalized,
      selection,
      rejected: penalized
        .filter(
          (row) =>
            !selection.results.some(
              (accepted) => accepted.photoId === row.photoId
            )
        )
        .map((row) => ({
          photoId: row.photoId,
          reason:
            row.primarySimilarity < selection.consensusCutoff
              ? "below-support-floor"
              : "no-independent-support",
        })),
    }));
    if (missingScoreIds.size > 0) {
      selection.cutoffReason = "missing-photo-vector";
    }
    recordSearchDuration(options, "rankingMs", scoringStarted);
    const enoughForPage = selection.results.length >= limit;
    const hasMore = !exhausted;
    checkSearch(options);
    options?.onCandidates?.({
      ...selection,
      candidateMinimum,
      candidateDepth,
      hasMore,
      plan,
      promptGroupCount,
      sensitivity,
      sensitivityMultiplier: getSensitivityMultiplier(sensitivity),
    });

    if (
      options?.candidateDepth !== undefined ||
      missingScoreIds.size > 0 ||
      enoughForPage ||
      exhausted
    ) {
      console.log(
        `[AI] Semantic relevance: policy=${getSemanticPolicyVersion()} model=${model.kind} intent=${plan.intent} primary="${plan.prompts[primaryPromptIndex]?.text ?? ""}" prompts=${plan.rawPromptCount}->${plan.prompts.length} groups=${promptGroupCount} depth=${candidateDepth}/${rowCount} top=${selection.topSimilarity.toFixed(4)} cutoff=${selection.finalCutoff.toFixed(4)} reason=${selection.cutoffReason} strong=${selection.strongAccepted} supported=${selection.supportedAccepted} rejectedWeak=${selection.rejectedWeak} accepted=${selection.results.length} hasMore=${hasMore}`
      );
      return {
        candidateMinimum,
        candidateDepth,
        consensusCutoff: selection.consensusCutoff,
        cutoffReason: selection.cutoffReason,
        finalCutoff: selection.finalCutoff,
        hasMore,
        promptGroupCount,
        rejectedWeak: selection.rejectedWeak,
        results: selection.results,
        supportCandidates: selection.supportCandidates,
        supportCutoff: selection.supportCutoff,
        strongAccepted: selection.strongAccepted,
        strongCutoff: selection.strongCutoff,
        supportedAccepted: selection.supportedAccepted,
        topSimilarity: selection.topSimilarity,
      };
    }

    candidateDepth = Math.min(
      rowCount,
      Math.max(candidateDepth + 200, candidateDepth * 2)
    );
  }

  return {
    candidateMinimum: 0,
    candidateDepth: 0,
    consensusCutoff: 0,
    cutoffReason: "no-candidates",
    finalCutoff: 0,
    hasMore: false,
    promptGroupCount,
    rejectedWeak: 0,
    results: [],
    supportCandidates: [],
    supportCutoff: 0,
    strongAccepted: 0,
    strongCutoff: 0,
    supportedAccepted: 0,
    topSimilarity: 0,
  };
}

// ── AI 文本搜索 TTL 缓存 ────────────────────────────────────────────
// 避免相同 query 短时间内反复触发 SigLIP 文本推理（~50ms）+ LanceDB 搜索
interface SearchCacheEntry {
  result: SemanticTextSearchResult;
  timestamp: number;
}
const textSearchCache = new Map<string, SearchCacheEntry>();
const pendingTextSearches = new Map<
  string,
  Promise<SemanticTextSearchResult>
>();
const SEARCH_CACHE_TTL = 2 * 60 * 1000; // 2 minutes
const MAX_SEARCH_CACHE = 30;
let warmedModel: typeof embeddingModel = null;
let warmedTable: typeof photoTable = null;
let searchCacheModel: typeof embeddingModel = null;
let searchCacheTable: typeof photoTable = null;

function getEffectiveVectorCompatibility(): VectorCompatibility | null {
  const runtime = getActiveEmbeddingRuntime();
  if (!runtime) {
    return null;
  }
  const model = getActiveEmbeddingModel();
  return resolveRuntimeVectorCompatibility(
    {
      adapterId: model.adapterId,
      dimensions: model.vectorDimensions,
      fingerprint: getActiveEmbeddingFingerprint(),
    },
    runtime,
    runtime.vectorCompatibility
  );
}

export function isAiSearchReady(): boolean {
  return (
    embeddingModel !== null &&
    photoTable !== null &&
    warmedModel === embeddingModel &&
    warmedTable === photoTable
  );
}

function getCachedSearch(cacheKey: string): SemanticTextSearchResult | null {
  const entry = textSearchCache.get(cacheKey);
  if (!entry) {
    return null;
  }
  if (Date.now() - entry.timestamp > SEARCH_CACHE_TTL) {
    textSearchCache.delete(cacheKey);
    return null;
  }
  // LRU: 命中时移到末尾
  textSearchCache.delete(cacheKey);
  textSearchCache.set(cacheKey, entry);
  return entry.result;
}

function setCachedSearch(
  cacheKey: string,
  result: SemanticTextSearchResult
): void {
  if (textSearchCache.size >= MAX_SEARCH_CACHE) {
    const lru = textSearchCache.keys().next().value;
    if (lru !== undefined) {
      textSearchCache.delete(lru);
    }
  }
  textSearchCache.delete(cacheKey);
  textSearchCache.set(cacheKey, { result, timestamp: Date.now() });
}

export async function searchByText(
  query: string,
  limit = 50
): Promise<Array<{ photoId: number; similarity: number }>> {
  return (await searchByTextWithPlan(query, limit)).results
    .slice(0, limit)
    .map(({ photoId, similarity }) => ({ photoId, similarity }));
}

export interface SemanticTextSearchResult {
  candidateDepth: number;
  candidateMinimum?: number;
  consensusCutoff: number;
  cutoffReason: string;
  finalCutoff: number;
  hasMore: boolean;
  plan: SemanticQueryPlan;
  promptGroupCount: number;
  rejectedWeak: number;
  results: RankedSemanticSearchResult[];
  sensitivity?: SearchSensitivity;
  sensitivityMultiplier?: number;
  strongAccepted: number;
  strongCutoff: number;
  supportCandidates: RankedSemanticSearchResult[];
  supportCutoff: number;
  supportedAccepted: number;
  topSimilarity: number;
}

export async function searchByTextWithPlan(
  query: string,
  limit = 50,
  options?: SemanticSearchOptions
): Promise<SemanticTextSearchResult> {
  if (!query.trim()) {
    return {
      candidateDepth: 0,
      consensusCutoff: 0,
      cutoffReason: "empty-query",
      finalCutoff: 0,
      hasMore: false,
      plan: await prepareSemanticQueryPlan(""),
      promptGroupCount: 0,
      rejectedWeak: 0,
      results: [],
      supportCandidates: [],
      supportCutoff: 0,
      strongAccepted: 0,
      strongCutoff: 0,
      supportedAccepted: 0,
      topSimilarity: 0,
    };
  }

  const sensitivity = getActiveSearchSensitivity();
  checkSearch(options);
  const revision = getVectorSearchRevision();
  const cacheKey = JSON.stringify({
    revision,
    sourceRevision: options?.sourceRevision,
    scope: options?.scopeKey ?? options?.allowedPhotoIds,
    candidateDepth: options?.candidateDepth,
    embeddingFingerprint: getActiveEmbeddingFingerprint(),
    limit,
    plan: options?.plan,
    queryPlanFingerprint: getSemanticQueryPlanFingerprint(
      getTranslationModelVersion()
    ),
    policy: getSemanticPolicyVersion(),
    thresholdProfile: getSemanticSearchThresholdIdentity(),
    query: query.trim(),
    sensitivity,
    strategy: "hybrid-zh-v2",
    translation: getTranslationModelVersion(),
    version: SEMANTIC_QUERY_PLAN_VERSION,
  });
  const pending = options ? undefined : pendingTextSearches.get(cacheKey);
  if (pending) {
    console.log(`[AI] searchByText IN-FLIGHT HIT: limit=${limit}`);
    return pending;
  }

  if (searchCacheModel !== embeddingModel || searchCacheTable !== photoTable) {
    textSearchCache.clear();
    searchCacheModel = embeddingModel;
    searchCacheTable = photoTable;
  }

  // TTL cache check — avoids redundant SigLIP inference + LanceDB search
  const cached = getCachedSearch(cacheKey);
  if (cached) {
    traceSearchQuality("semantic-cache", () => ({ hit: true, result: cached }));
    if (options?.diagnostics) {
      options.diagnostics.cacheHit = true;
    }
    console.log(`[AI] searchByText CACHE HIT: limit=${limit}`);
    return cached;
  }

  const searchPromise = (async () => {
    await measureSearch(options, "preparationMs", () =>
      waitForSearch(initVectorDB(), options)
    );
    return performTextSearch(
      query,
      limit,
      cacheKey,
      sensitivity,
      options,
      revision
    );
  })();
  if (!options) {
    pendingTextSearches.set(cacheKey, searchPromise);
  }
  try {
    return await waitForSearch(searchPromise, options);
  } finally {
    if (pendingTextSearches.get(cacheKey) === searchPromise) {
      pendingTextSearches.delete(cacheKey);
    }
  }
}

function queryEvidenceFailure(plan: SemanticQueryPlan): string | null {
  if (!plan.prompts.some((prompt) => prompt.role === "primary")) {
    return "missing-primary-query";
  }
  if (
    plan.negativeTerms &&
    plan.negativePrompts.length !== plan.negativeTerms.length
  ) {
    return "missing-negative-query";
  }
  return null;
}

function semanticScopeCacheKey(options?: SemanticSearchOptions): string {
  return `${JSON.stringify(options?.scopeKey ?? options?.allowedPhotoIds)}:${options?.candidateDepth ?? "auto"}`;
}

async function performTextSearch(
  query: string,
  limit: number,
  cacheKey: string,
  sensitivity: SearchSensitivity,
  options?: SemanticSearchOptions,
  revision = getVectorSearchRevision()
): Promise<SemanticTextSearchResult> {
  const totalStartedAt = Date.now();
  const timings: SearchTimings = { embedMs: 0, vectorMs: 0 };
  const initStartedAt = Date.now();

  try {
    await measureSearch(options, "preparationMs", () =>
      waitForSearch(loadModel(), options)
    );
  } catch (err: unknown) {
    checkSearch(options);
    console.error(
      "[AI] searchByText: model load failed:",
      getErrorMessage(err)
    );
    return {
      candidateDepth: 0,
      consensusCutoff: 0,
      cutoffReason: "model-load-failed",
      finalCutoff: 0,
      hasMore: false,
      plan: await prepareSemanticQueryPlan(query, {
        translate: async () => "",
      }),
      promptGroupCount: 0,
      rejectedWeak: 0,
      results: [],
      supportCandidates: [],
      supportCutoff: 0,
      strongAccepted: 0,
      strongCutoff: 0,
      supportedAccepted: 0,
      topSimilarity: 0,
    };
  }

  const initMs = Date.now() - initStartedAt;

  const vectorCompatibility = getEffectiveVectorCompatibility();
  if (
    vectorCompatibility &&
    !isVectorCompatibilitySearchable(vectorCompatibility)
  ) {
    console.error(
      `[AI] searchByText blocked by vector compatibility: ${vectorCompatibility}`
    );
    return {
      candidateDepth: 0,
      consensusCutoff: 0,
      cutoffReason: `vector-${vectorCompatibility}`,
      finalCutoff: 0,
      hasMore: false,
      plan: await prepareSemanticQueryPlan(query, {
        translate: async () => "",
      }),
      promptGroupCount: 0,
      rejectedWeak: 0,
      results: [],
      supportCandidates: [],
      supportCutoff: 0,
      strongAccepted: 0,
      strongCutoff: 0,
      supportedAccepted: 0,
      topSimilarity: 0,
    };
  }

  if (!(embeddingModel && photoTable)) {
    console.warn("[AI] searchByText: AI not initialized");
    return {
      candidateDepth: 0,
      consensusCutoff: 0,
      cutoffReason: "ai-not-initialized",
      finalCutoff: 0,
      hasMore: false,
      plan: await prepareSemanticQueryPlan(query, {
        translate: async () => "",
      }),
      promptGroupCount: 0,
      rejectedWeak: 0,
      results: [],
      supportCandidates: [],
      supportCutoff: 0,
      strongAccepted: 0,
      strongCutoff: 0,
      supportedAccepted: 0,
      topSimilarity: 0,
    };
  }

  const parseStartedAt = Date.now();
  const plan =
    options?.plan ??
    (await measureSearch(options, "translationMs", () =>
      waitForSearch(
        getSemanticQueryPlan(query, { rewritten: options?.rewritten }),
        options
      )
    ));
  const parseMs = Date.now() - parseStartedAt;
  traceSearchQuality("query-plan", () => ({
    query,
    plan,
    rewritten: options?.rewritten,
  }));
  const effectiveCacheKey =
    `${revision}:${options?.sourceRevision ?? ""}:${semanticScopeCacheKey(options)}:` +
    semanticQueryPlanCacheKey(
      plan,
      getActiveEmbeddingFingerprint(),
      limit,
      getTranslationModelVersion(),
      sensitivity
    );
  const evidenceFailure = queryEvidenceFailure(plan);
  const planCached = evidenceFailure
    ? null
    : getCachedSearch(effectiveCacheKey);
  if (planCached) {
    traceSearchQuality("semantic-cache", () => ({
      hit: true,
      result: planCached,
    }));
    if (options?.diagnostics) {
      options.diagnostics.cacheHit = true;
    }
    if (revision === getVectorSearchRevision()) {
      setCachedSearch(cacheKey, planCached);
    }
    return planCached;
  }
  const texts = [
    ...plan.prompts.map((prompt) => prompt.text),
    ...plan.negativePrompts,
  ];
  const canScoreQuery = evidenceFailure === null;
  const textModelInstance = embeddingModel;
  const textModelFingerprint = getActiveEmbeddingFingerprint();
  const vectors = canScoreQuery
    ? await measureSearch(options, "textEncodingMs", () =>
        waitForSearch(embedSearchTexts(texts, timings), options)
      )
    : [];
  checkSearch(options);
  const queuedAt = performance.now();
  const semanticSearch = canScoreQuery
    ? await withVectorDbOperation(async () => {
        checkSearch(options);
        assertCurrentTextModel(textModelInstance, textModelFingerprint);
        if (options?.diagnostics) {
          options.diagnostics.timings.queueMs = performance.now() - queuedAt;
        }
        const result = await multiPromptSearch(
          plan,
          limit,
          timings,
          sensitivity,
          options,
          vectors
        );
        assertCurrentTextModel(textModelInstance, textModelFingerprint);
        return result;
      })
    : {
        candidateMinimum: 0,
        candidateDepth: 0,
        consensusCutoff: 0,
        cutoffReason: evidenceFailure,
        finalCutoff: 0,
        hasMore: false,
        promptGroupCount: 0,
        rejectedWeak: 0,
        results: [],
        supportCandidates: [],
        supportCutoff: 0,
        strongAccepted: 0,
        strongCutoff: 0,
        supportedAccepted: 0,
        topSimilarity: 0,
      };
  const searchResult = {
    plan,
    ...semanticSearch,
    sensitivity,
    sensitivityMultiplier: getSensitivityMultiplier(sensitivity),
  };

  checkSearch(options);
  if (
    canScoreQuery &&
    semanticSearch.cutoffReason !== "missing-photo-vector" &&
    revision === getVectorSearchRevision()
  ) {
    setCachedSearch(cacheKey, searchResult);
    if (effectiveCacheKey !== cacheKey) {
      setCachedSearch(effectiveCacheKey, searchResult);
    }
  }
  searchCacheModel = embeddingModel;
  searchCacheTable = photoTable;
  warmedModel = embeddingModel;
  warmedTable = photoTable;
  console.log(
    `[AI] searchByText timing: language=${plan.language} intent=${plan.intent} translation=${plan.translationMode} coverage=${Math.round(plan.coverage * 100)} prompts=${plan.rawPromptCount}->${plan.prompts.length} groups=${semanticSearch.promptGroupCount} negatives=${plan.negativePrompts.length} results=${semanticSearch.results.length} init=${initMs}ms parse=${parseMs}ms embed=${timings.embedMs}ms vector=${timings.vectorMs}ms total=${Date.now() - totalStartedAt}ms`
  );
  return searchResult;
}

let warmupPromise: Promise<void> | null = null;

export function warmupAiSearch(): Promise<void> {
  if (!warmupPromise) {
    warmupPromise = (async () => {
      const startedAt = Date.now();
      await loadModel();
      await initVectorDB();
      const vectorCompatibility = getEffectiveVectorCompatibility();
      if (
        vectorCompatibility &&
        !isVectorCompatibilitySearchable(vectorCompatibility)
      ) {
        throw new Error(
          `Vector store is incompatible with active embedding model (${vectorCompatibility})`
        );
      }
      if (!(embeddingModel && photoTable)) {
        return;
      }

      const timings: SearchTimings = { embedMs: 0, vectorMs: 0 };
      const [vector] = await embedSearchTexts(["a photo"], timings);
      await withVectorDbOperation(async () => {
        const table = photoTable;
        if (!table) {
          return;
        }
        const rowCount = await table.countRows();
        if (vector && rowCount > 0) {
          await table
            .vectorSearch(vector)
            .distanceType("cosine")
            .limit(1)
            .toArray();
        }
      });
      warmedModel = embeddingModel;
      warmedTable = photoTable;
      if (_localModelPath) {
        warmupTranslationWorker(_localModelPath).catch(() => undefined);
      }
      console.log(
        `[AI] Semantic search warmup completed in ${Date.now() - startedAt}ms`
      );
    })().finally(() => {
      warmupPromise = null;
    });
  }

  return warmupPromise;
}

let imageRequest = 0;
export function searchByImage(
  imagePath: string,
  limit = 20,
  allowedPhotoIds?: number[]
): Promise<Array<{ photoId: number; similarity: number }>> {
  const request = ++imageRequest;
  return initVectorDB().then(() =>
    performSearchByImage(imagePath, limit, request, allowedPhotoIds)
  );
}

async function performSearchByImage(
  imagePath: string,
  limit: number,
  request: number,
  allowedPhotoIds?: number[]
) {
  const table = photoTable;
  const fingerprint = getActiveEmbeddingRuntime()?.fingerprint;
  if (allowedPhotoIds?.length === 0) {
    return [];
  }
  if (
    !(
      imagePath &&
      (await fs.promises.stat(imagePath).catch(() => null))?.isFile()
    ) ||
    request !== imageRequest
  ) {
    return [];
  }

  const vectorCompatibility = getEffectiveVectorCompatibility();
  if (
    vectorCompatibility &&
    !isVectorCompatibilitySearchable(vectorCompatibility)
  ) {
    console.error(
      `[AI] searchByImage blocked by vector compatibility: ${vectorCompatibility}`
    );
    return [];
  }

  if (!photoTable) {
    console.warn("[AI] searchByImage: AI not initialized");
    return [];
  }

  let localModelPath = _localModelPath;
  if (!localModelPath) {
    localModelPath = await ensureLocalModel();
    setLocalModelPath(localModelPath);
  }

  let queryVector: number[];
  try {
    const { embedSingleImage, isPoolReady } = await import(
      "@/services/embed-worker-pool"
    );
    if (isPoolReady()) {
      queryVector = await embedSingleImage(imagePath, localModelPath);
    } else {
      queryVector = await embedImageInWorker(imagePath, localModelPath);
    }
  } catch {
    try {
      queryVector = await embedImageInWorker(imagePath, localModelPath);
    } catch (fallbackErr: unknown) {
      console.error(
        "[AI] searchByImage: image embedding failed:",
        getErrorMessage(fallbackErr)
      );
      return [];
    }
  }

  const model = getActiveEmbeddingModel();
  if (!isValidEmbeddingVector(queryVector, model)) {
    console.error(
      `[AI] searchByImage rejected invalid ${model.displayName} query vector: expected=${model.vectorDimensions} actual=${queryVector.length}`
    );
    return [];
  }

  return withVectorDbOperation(
    async () => {
      if (
        !table ||
        table !== photoTable ||
        fingerprint !== getActiveEmbeddingRuntime()?.fingerprint ||
        request !== imageRequest
      ) {
        return [];
      }
      const rowCount = await table.countRows();
      return searchVector(
        queryVector,
        limit,
        Number.POSITIVE_INFINITY,
        rowCount,
        {
          allowedPhotoIds,
          deadline: Number.POSITIVE_INFINITY,
        }
      );
    },
    { kind: "search", count: 1 }
  );
}
