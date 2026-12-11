import {
  type MediaFacts,
  supportsMediaCapability,
} from "@/utils/media-capabilities";
export interface DuplicatePhoto extends MediaFacts {
  createdAt: number;
  fileDate: number | null;
  filename: string;
  fileSize: number | null;
  height: number | null;
  id: number;
  path: string;
  thumbnailPath: string | null;
  width: number | null;
}

export interface DuplicatePairRecord {
  clipSimilarity: number | null;
  distance: number;
  matchType: "exact" | "phash" | "clip_confirmed";
  pairId: number;
  photoA: DuplicatePhoto;
  photoB: DuplicatePhoto;
  status: "pending" | "confirmed" | "dismissed";
}

export interface DuplicateGroup {
  estimatedReclaimBytes: number;
  groupKey: string;
  matchType: "exact" | "similar";
  pairIds: number[];
  photos: DuplicatePhoto[];
  recommendedKeepId: number;
  status: "active" | "dismissed";
}

export interface DuplicateSequenceSummary {
  memberCount: number;
  representativePhotoId: number | null;
  sequenceId: number;
  type: "burst" | "timelapse";
}

export interface DuplicateGroupSummary {
  estimatedReclaimBytes: number;
  fileSizeByPhotoId?: Record<number, number | null>;
  groupKey: string;
  groupVersion?: string;
  ignoreState?: "ACTIVE" | "IGNORED";
  matchType: "exact" | "similar";
  pairCount: number;
  photoCount: number;
  previewPhotos: DuplicatePhoto[];
  recommendedKeepId: number;
  reviewComplete?: boolean;
  reviewDecisions?: Record<number, DuplicatePhotoDecision>;
  reviewNeedsReview?: boolean;
  reviewPhotoIds?: number[];
  reviewRevision?: number;
  sequenceSummaries: DuplicateSequenceSummary[];
  status: "active" | "dismissed";
}

export interface DuplicateGroupPhotosResult {
  groupKey: string;
  hasMore: boolean;
  limit: number;
  offset: number;
  photos: DuplicatePhoto[];
  total: number;
}

export interface DuplicateRelationRef {
  id: number;
  photoAId: number;
  photoBId: number;
}

export type DuplicatePhotoDecision = "KEEP" | "DELETE" | "UNDECIDED";

export interface DuplicateCleanupSelection {
  deletePhotoIds: number[];
  keepPhotoIds: number[];
  pairIds: number[];
}

export function validateDuplicateCleanupGroup(
  relations: DuplicateRelationRef[],
  request: DuplicateCleanupSelection
): number[] {
  const pairIds = [...new Set(request.pairIds)];
  if (pairIds.length !== request.pairIds.length) {
    throw new Error("Duplicate relationship submitted more than once");
  }
  const relationIds = new Set(relations.map((relation) => relation.id));
  if (
    relations.length !== pairIds.length ||
    relationIds.size !== relations.length ||
    pairIds.some((pairId) => !relationIds.has(pairId))
  ) {
    throw new Error("Duplicate group is stale; rescan before cleaning");
  }
  const relatedPhotoIds = new Set<number>();
  const adjacency = new Map<number, number[]>();
  for (const relation of relations) {
    relatedPhotoIds.add(relation.photoAId);
    relatedPhotoIds.add(relation.photoBId);
    adjacency.set(relation.photoAId, [
      ...(adjacency.get(relation.photoAId) ?? []),
      relation.photoBId,
    ]);
    adjacency.set(relation.photoBId, [
      ...(adjacency.get(relation.photoBId) ?? []),
      relation.photoAId,
    ]);
  }
  const uniqueKeepPhotoIds = [...new Set(request.keepPhotoIds)];
  if (uniqueKeepPhotoIds.length !== request.keepPhotoIds.length) {
    throw new Error("A photo decision was submitted more than once");
  }
  if (uniqueKeepPhotoIds.length === 0) {
    throw new Error("A duplicate group must retain at least one photo");
  }
  if (uniqueKeepPhotoIds.some((id) => !relatedPhotoIds.has(id))) {
    throw new Error("Keeper does not belong to the duplicate group");
  }
  const firstPhotoId = relatedPhotoIds.values().next().value;
  if (firstPhotoId === undefined) {
    throw new Error("Duplicate group is empty");
  }
  const connected = new Set<number>();
  const queue = [firstPhotoId];
  while (queue.length > 0) {
    const current = queue.pop();
    if (current === undefined || connected.has(current)) {
      continue;
    }
    connected.add(current);
    queue.push(...(adjacency.get(current) ?? []));
  }
  if (connected.size !== relatedPhotoIds.size) {
    throw new Error("Duplicate relationships do not form one group");
  }
  const deletePhotoIds = [...new Set(request.deletePhotoIds)];
  if (deletePhotoIds.length !== request.deletePhotoIds.length) {
    throw new Error("A photo decision was submitted more than once");
  }
  if (
    deletePhotoIds.some((id) => uniqueKeepPhotoIds.includes(id)) ||
    deletePhotoIds.some((id) => !relatedPhotoIds.has(id)) ||
    deletePhotoIds.length >= relatedPhotoIds.size ||
    uniqueKeepPhotoIds.length + deletePhotoIds.length !== relatedPhotoIds.size
  ) {
    throw new Error(
      "A duplicate group must retain at least one photo and decide every member"
    );
  }
  return deletePhotoIds;
}

function compareKeeperCandidates(a: DuplicatePhoto, b: DuplicatePhoto): number {
  const aPixels = (a.width ?? 0) * (a.height ?? 0);
  const bPixels = (b.width ?? 0) * (b.height ?? 0);
  if (aPixels !== bPixels) {
    return bPixels - aPixels;
  }
  if ((a.fileSize ?? 0) !== (b.fileSize ?? 0)) {
    return (b.fileSize ?? 0) - (a.fileSize ?? 0);
  }
  if ((a.fileDate ?? a.createdAt) !== (b.fileDate ?? b.createdAt)) {
    return (a.fileDate ?? a.createdAt) - (b.fileDate ?? b.createdAt);
  }
  return a.id - b.id;
}

/** Deterministic rule ordering used by both recommendations and bulk review. */
export function rankDuplicatePhotos(
  photos: DuplicatePhoto[]
): DuplicatePhoto[] {
  return [...photos].sort(compareKeeperCandidates);
}

export function recommendDuplicateKeeper(photos: DuplicatePhoto[]): number {
  if (photos.length === 0) {
    throw new Error("Cannot recommend a keeper for an empty duplicate group");
  }
  return rankDuplicatePhotos(photos)[0].id;
}

export function createExactDuplicatePairs(
  photoIds: readonly number[]
): Array<{ photoAId: number; photoBId: number }> {
  const sortedIds = [...new Set(photoIds)].sort((a, b) => a - b);
  const anchor = sortedIds[0];
  if (anchor === undefined) {
    return [];
  }
  return sortedIds.slice(1).map((photoId) => ({
    photoAId: anchor,
    photoBId: photoId,
  }));
}

// Never allow an exact edge to bridge an animation into a visual group.
function protectedExactMembers(pairs: DuplicatePairRecord[]) {
  const links = new Map<number, number[]>();
  const excluded = new Set<number>();
  for (const { photoA, photoB, matchType } of pairs) {
    for (const [a, b] of [
      [photoA, photoB],
      [photoB, photoA],
    ]) {
      if (!supportsMediaCapability(a, "similar-detection")) {
        excluded.add(a.id);
      }
      if (matchType === "exact") {
        const ids = links.get(a.id) ?? [];
        ids.push(b.id);
        links.set(a.id, ids);
      }
    }
  }
  for (const id of excluded) {
    for (const linked of links.get(id) ?? []) {
      excluded.add(linked);
    }
  }
  return excluded;
}

/**
 * Converts the persisted pair graph into disjoint connected components. A photo
 * therefore appears in at most one group, even when several detection methods
 * produced overlapping edges.
 */
export function groupDuplicatePairs(
  pairs: DuplicatePairRecord[]
): DuplicateGroup[] {
  const parent = new Map<number, number>();

  function find(id: number): number {
    const current = parent.get(id);
    if (current === undefined) {
      parent.set(id, id);
      return id;
    }
    if (current === id) {
      return id;
    }
    const root = find(current);
    parent.set(id, root);
    return root;
  }

  function union(a: number, b: number): void {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) {
      parent.set(Math.max(rootA, rootB), Math.min(rootA, rootB));
    }
  }

  const protectedIds = protectedExactMembers(pairs);
  const uniquePairs = new Map<number, DuplicatePairRecord>();
  for (const pair of pairs) {
    if (
      pair.photoA.id === pair.photoB.id ||
      pair.photoA.mediaType === "video" ||
      pair.photoB.mediaType === "video" ||
      (pair.matchType !== "exact" &&
        (protectedIds.has(pair.photoA.id) || protectedIds.has(pair.photoB.id)))
    ) {
      continue;
    }
    uniquePairs.set(pair.pairId, pair);
    union(pair.photoA.id, pair.photoB.id);
  }

  const components = new Map<number, DuplicatePairRecord[]>();
  for (const pair of uniquePairs.values()) {
    const root = find(pair.photoA.id);
    const component = components.get(root);
    if (component) {
      component.push(pair);
    } else {
      components.set(root, [pair]);
    }
  }

  return [...components.values()]
    .map((component): DuplicateGroup => {
      const photoMap = new Map<number, DuplicatePhoto>();
      for (const pair of component) {
        photoMap.set(pair.photoA.id, pair.photoA);
        photoMap.set(pair.photoB.id, pair.photoB);
      }
      const photos = [...photoMap.values()].sort((a, b) => a.id - b.id);
      const recommendedKeepId = recommendDuplicateKeeper(photos);
      const matchType = component.every((pair) => pair.matchType === "exact")
        ? "exact"
        : "similar";
      const status = component.every((pair) => pair.status === "dismissed")
        ? "dismissed"
        : "active";
      const estimatedReclaimBytes = photos.reduce(
        (total, photo) =>
          photo.id === recommendedKeepId
            ? total
            : total + (photo.fileSize ?? 0),
        0
      );
      const pairIds = component
        .map((pair) => pair.pairId)
        .sort((a, b) => a - b);

      return {
        estimatedReclaimBytes,
        groupKey: `${matchType}:${photos.map((photo) => photo.id).join("-")}`,
        matchType,
        pairIds,
        photos,
        recommendedKeepId,
        status,
      };
    })
    .sort((a, b) => {
      if (a.status !== b.status) {
        return a.status === "active" ? -1 : 1;
      }
      if (a.matchType !== b.matchType) {
        return a.matchType === "exact" ? -1 : 1;
      }
      return a.groupKey.localeCompare(b.groupKey);
    });
}
