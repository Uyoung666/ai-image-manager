import type {
  LibraryPhotoStatus,
  LibrarySourceStatus,
} from "./library-reliability";

import type { MediaType, VideoMetadata } from "./media";

export const MAX_PHOTO_IDS_PER_REQUEST = 1000;

export const SEARCH_RESULT_SOURCES = ["tag", "semantic", "other"] as const;
export type SearchResultSource = (typeof SEARCH_RESULT_SOURCES)[number];
export type SearchSourceSummary = Record<
  "all" | SearchResultSource,
  { count: number; exact: boolean }
>;

export interface SearchTagMatch {
  name: string;
  origin: "manual" | "auto";
  userConfirmed: boolean;
}

export type SearchMatch = (
  | { kind: "color"; score: number }
  | { kind: "exact"; source: "filename" | "person" | "tag" }
  | {
      kind: "hybrid";
      evidence: ("semantic" | "tag")[];
      exactTags?: SearchTagMatch[];
      tagOrigin?: "manual" | "auto";
      tagNames: string[];
      /** 语义证据存在时的余弦相似度（用于归一化角标百分比） */
      score?: number;
    }
  | { kind: "tagFilter"; origin: "manual" | "auto" }
  | { kind: "image"; score: number }
  | { kind: "semantic"; score: number }
) & { metadataSources?: ("filename" | "person")[] };

export interface GifMetadata {
  animationDurationMs?: number | null;
  animationFrameCount?: number | null;
  animationLoopCount?: number | null;
}

export interface Photo extends LibraryPhotoStatus, GifMetadata, VideoMetadata {
  dominantColors?: string | null;
  fileDate?: number | null;
  filename: string;
  fileSize: number;
  format?: string | null;
  height: number;
  id: number;
  isFavorite?: boolean;
  isIndexed: boolean;
  /** Search-result display metadata. Ranking scores stay internal to search. */
  match?: SearchMatch;
  mediaType?: MediaType;
  path: string;
  score?: number;
  thumbnailPath: string | null;
  thumbnailSmallPath?: string | null;
  thumbnailVersion?: string;
  width: number;
}

export interface Folder {
  appearanceColor?: string | null;
  appearanceIcon?: FolderAppearanceIcon | null;
  displayName: string;
  id: number;
  parentId: number | null;
  path: string;
  photoCount: number;
  sourceStatus?: Exclude<LibrarySourceStatus, "missing">;
  totalPhotoCount?: number;
}

export type FolderAppearanceIcon =
  import("@/lib/folder-appearance").FolderAppearanceIcon;

export interface PhotoListResponse {
  items: Photo[];
  limit: number;
  offset: number;
  total: number;
  /** Total before the optional ungroupedOnly filter. */
  totalAll?: number;
}

export interface SearchResponse {
  completion?: import("./search-diagnostics").SearchCompletion;
  cursorExpired?: boolean;
  diagnostics?: import("./search-diagnostics").SearchDiagnostics;
  fallback?: "filename" | "tags";
  hasMore?: boolean;
  incompleteReason?: import("./search-diagnostics").SearchIncompleteReason;
  nextCursor?: string | null;
  nextOffset?: number | null;
  query?: string;
  results: Photo[];
  semantic?: {
    candidateMinimum?: number;
    candidateDepth?: number;
    autoTagRescued?: number;
    consensusCutoff?: number;
    cutoffReason?: string;
    finalCutoff?: number;
    hasMore?: boolean;
    indexedPhotos: number;
    searchSessionHit?: boolean;
    intent?: "object" | "scene" | "composed" | "unknown";
    promptGroupCount?: number;
    ignoredLowConfidenceTags?: number;
    manualExactAccepted?: number;
    reason?: string;
    /** Whether this query requires semantic inference (exact/time queries do not). */
    required?: boolean;
    rejectedWeak?: number;
    sensitivity?: "relaxed" | "standard" | "precise";
    sensitivityMultiplier?: number;
    state: "ready" | "partial" | "unavailable" | "error";
    strongAccepted?: number;
    strongCutoff?: number;
    semanticOnlyAccepted?: number;
    supportCutoff?: number;
    supportedAccepted?: number;
    tagSupportedAccepted?: number;
    topSimilarity?: number;
    totalPhotos: number;
    used: boolean;
  };
  semanticRequired?: boolean;
  snapshotVersion?: string;
  sources?: SearchSourceSummary;
  timeFilter?: {
    dateFrom: string;
    dateTo: string;
  };
  total: number;
  totalExact?: boolean;
}

export interface AiStatus {
  autoIndex?: import("@/services/ai-index-scheduler").AutoIndexStatus;
  coverageState: "ready" | "partial" | "unavailable" | "error";
  embeddingProgress: { processed: number; total: number; phase: string };
  hasVectors: boolean;
  indexedPhotos: number;
  indexReady: boolean;
  isEmbedding: boolean;
  lastError?: string;
  model: string;
  pendingPhotos: number;
  rebuildRequired?: boolean;
  totalPhotos: number;
  translationState?: "ready" | "loading" | "degraded" | "error";
  vectorBuildState?: "building" | "ready";
  vectorCompatibility?: import("@/services/ai/model-fingerprint").VectorCompatibility;
  vectorCount: number;
  vectorDB: string;
}

export interface Tag {
  color: string | null;
  id: number;
  name: string;
  photoCount?: number;
}
