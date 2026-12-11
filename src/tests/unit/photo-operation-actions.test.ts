import { beforeEach, expect, it, vi } from "vitest";
import { photoOperationActions } from "@/actions/photo-operations";

const actions = vi.hoisted(() => ({
  getPhotoActionScope: vi.fn(),
  deletePhotos: vi.fn(),
  restorePhotos: vi.fn(),
}));
vi.mock("@/ipc/manager", () => ({ ipc: { client: { photos: actions } } }));
beforeEach(() => vi.clearAllMocks());
it("shares the receipt across chunks and retains confirmed successes on partial failure", async () => {
  const ids = Array.from({ length: 1500 }, (_, index) => index + 1);
  actions.deletePhotos
    .mockImplementationOnce(({ ids, operationId }) =>
      Promise.resolve({
        deleted: 999,
        succeededIds: ids.slice(0, -1),
        deletionBatchId: operationId,
      })
    )
    .mockRejectedValueOnce(new Error("IPC failure"));
  const result = await photoOperationActions.deletePhotos({ ids });
  expect(result.deleted).toBe(999);
  expect(result.failedIds).toHaveLength(500);
  expect(actions.deletePhotos.mock.calls[0][0].operationId).toBe(
    actions.deletePhotos.mock.calls[1][0].operationId
  );
  expect(result.succeededIds).not.toContain(1000);
});
it("restores only receipt IDs with the expected deletion operation", async () => {
  actions.restorePhotos.mockResolvedValueOnce({
    succeededIds: [1],
    failed: [{ id: 2 }],
  });
  expect(await photoOperationActions.restoreDeleted([1, 2], "receipt")).toEqual(
    { succeededIds: [1], failed: 1 }
  );
  expect(actions.restorePhotos).toHaveBeenCalledWith({
    ids: [1, 2],
    expectedDeletionBatchId: "receipt",
  });
});

it("reports culling entries whose previous decision no longer applies", async () => {
  actions.deletePhotos.mockResolvedValueOnce({ succeededIds: [1] });
  const result = await photoOperationActions.deletePhotos({
    ids: [1, 2],
    cullSessionId: 3,
  });
  expect(actions.deletePhotos).toHaveBeenCalledWith(
    expect.objectContaining({ cullSessionId: 3 })
  );
  expect(result.succeededIds).toEqual([1]);
  expect(result.failedIds).toEqual([2]);
});

it("deduplicates across IPC chunks and retains ordered media scopes and counts", async () => {
  const ids = Array.from({ length: 1002 }, (_, index) => 1002 - index);
  actions.getPhotoActionScope.mockImplementation(
    ({ ids: chunk }: { ids: number[] }) => ({
      selectedCount: chunk.length,
      imageIds: chunk.filter((id) => id !== 1),
      cullIds: chunk.filter((id) => id > 2),
      staticAnalysisIds: chunk.filter((id) => id > 2),
      videoCount: Number(chunk.includes(1)),
      gifCount: Number(chunk.includes(2)),
      animatedGifCount: Number(chunk.includes(2)),
      unknownGifCount: 0,
    })
  );
  const scope = await photoOperationActions.getActionScope([
    ...ids,
    1002,
    1,
    2,
  ]);
  expect(
    actions.getPhotoActionScope.mock.calls.map(([arg]) => arg.ids.length)
  ).toEqual([1000, 2]);
  expect(scope).toMatchObject({
    selectedCount: 1002,
    imageIds: ids.slice(0, -1),
    cullIds: ids.slice(0, -2),
    staticAnalysisIds: ids.slice(0, -2),
    videoCount: 1,
    gifCount: 1,
    animatedGifCount: 1,
    unknownGifCount: 0,
  });
});
