export type EmbeddingWorkerFailureCode = "runtime" | "memory" | "worker";

export interface EmbedWorkerResult {
  error?: string;
  errorCode?: string;
  id: number;
  stage?: string;
  vector?: number[];
}

export class EmbeddingWorkerError extends Error {
  readonly code: EmbeddingWorkerFailureCode;

  constructor(code: EmbeddingWorkerFailureCode, message: string) {
    super(message);
    this.code = code;
    this.name = "EmbeddingWorkerError";
  }
}

export class EmbeddingDecoderCrash extends Error {}

const MEMORY_ERROR =
  /out of memory|not enough memory|paging file|virtualalloc failed|failed to (?:allocate|reserve)(?: virtual)? memory|bad_alloc|\bENOMEM\b|0xc0000017|0xc000012d|3221225495|3221225773/i;

export function isEmbeddingMemoryError(message: string): boolean {
  return MEMORY_ERROR.test(message);
}

export function embeddingWorkerError(
  message: string,
  code: EmbeddingWorkerFailureCode = "worker"
): EmbeddingWorkerError {
  return new EmbeddingWorkerError(
    isEmbeddingMemoryError(message) ? "memory" : code,
    message
  );
}

export function checkEmbeddingResultFailures(results: EmbedWorkerResult[]) {
  for (const result of results) {
    if (result.error && isEmbeddingMemoryError(result.error)) {
      throw embeddingWorkerError(result.error);
    }
    if (result.errorCode === "MODEL_NOT_INITIALIZED") {
      throw embeddingWorkerError(
        result.error ?? "Embedding model not initialized"
      );
    }
  }
}

interface Photo {
  id: number;
  path: string;
}

type Dispatch = (batch: Photo[]) => Promise<EmbedWorkerResult[]>;

/** Share the consecutive failure limit across all batches in one indexing run. */
export function createEmbeddingBatchRecovery(
  shouldStop: () => boolean,
  shouldPropagate: (error: unknown) => boolean,
  logRetry: (attempt: number, error: unknown) => void
) {
  const maxFailures = 3;
  let consecutiveFailures = 0;
  let fatal: EmbeddingWorkerError | undefined;

  function countFailure(error: unknown): void {
    consecutiveFailures++;
    logRetry(consecutiveFailures, error);
    if (consecutiveFailures >= maxFailures) {
      fatal ??= embeddingWorkerError(
        `Embedding worker failed ${maxFailures} times in succession: ${String(error)}`
      );
      throw fatal;
    }
  }

  async function splitDecoderBatch(
    batch: Photo[],
    dispatch: Dispatch,
    error: EmbeddingDecoderCrash
  ): Promise<EmbedWorkerResult[]> {
    if (batch.length === 1) {
      return [
        {
          id: batch[0].id,
          stage: "decode",
          errorCode: "IMAGE_DECODE_FAILED",
          error: error.message,
        },
      ];
    }
    const mid = Math.floor(batch.length / 2);
    const left = await run(batch.slice(0, mid), dispatch);
    const right = await run(batch.slice(mid), dispatch);
    return [...left, ...right];
  }

  async function run(
    batch: Photo[],
    dispatch: Dispatch
  ): Promise<EmbedWorkerResult[]> {
    if (fatal) {
      throw fatal;
    }
    if (shouldStop()) {
      return [];
    }
    try {
      const results = await dispatch(batch);
      checkEmbeddingResultFailures(results);
      consecutiveFailures = 0;
      return results;
    } catch (error) {
      if (shouldStop()) {
        return [];
      }
      if (shouldPropagate(error)) {
        throw error;
      }
      if (error instanceof EmbeddingWorkerError) {
        fatal ??= error;
        throw fatal;
      }
      if (error instanceof EmbeddingDecoderCrash) {
        return splitDecoderBatch(batch, dispatch, error);
      }
      countFailure(error);
      return run(batch, dispatch);
    }
  }
  return run;
}
