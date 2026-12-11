import { ipc } from "@/ipc/manager";
import { VIDEO_IMPORT_SETTING } from "@/types/media";
import { emptyActionScope } from "@/utils/media-capabilities";
import { openFolderDialog } from "./shell";

export async function selectFolderToRescan() {
  const folder = await openFolderDialog();
  return folder?.path
    ? ipc.client.photos.scanFolder({ path: folder.path })
    : null;
}

export async function readVideoImportSetting(): Promise<boolean> {
  return (
    (await ipc.client.settings.getAppSetting({ key: VIDEO_IMPORT_SETTING }))
      ?.value !== "false"
  );
}

export async function writeVideoImportSetting(enabled: boolean): Promise<void> {
  await ipc.client.settings.setAppSetting({
    key: VIDEO_IMPORT_SETTING,
    value: String(enabled),
  });
}
export const photoOperationActions = {
  listDeletedPhotos: (
    input: Parameters<typeof ipc.client.photos.listDeletedPhotos>[0]
  ) => ipc.client.photos.listDeletedPhotos(input),
  async getActionScope(input: number[]) {
    const ids = [...new Set(input)];
    const result = emptyActionScope();
    for (let offset = 0; offset < ids.length; offset += 1000) {
      const scope = await ipc.client.photos.getPhotoActionScope({
        ids: ids.slice(offset, offset + 1000),
      });
      for (const key of ["imageIds", "cullIds", "staticAnalysisIds"] as const) {
        result[key].push(...scope[key]);
      }
      for (const key of [
        "selectedCount",
        "videoCount",
        "gifCount",
        "animatedGifCount",
        "unknownGifCount",
      ] as const) {
        result[key] += scope[key];
      }
    }
    return result;
  },
  deletePhoto: (input: Parameters<typeof ipc.client.photos.deletePhoto>[0]) =>
    ipc.client.photos.deletePhoto(input),
  deletePhotos: async (
    input: Parameters<typeof ipc.client.photos.deletePhotos>[0]
  ) => {
    const deletionBatchId = crypto.randomUUID();
    const ids = [...new Set(input.ids)];
    const succeededIds: number[] = [];
    const failedIds: number[] = [];
    for (let offset = 0; offset < ids.length; offset += 1000) {
      const chunk = ids.slice(offset, offset + 1000);
      try {
        const result = await ipc.client.photos.deletePhotos({
          ids: chunk,
          operationId: deletionBatchId,
          ...(input.cullSessionId === undefined
            ? {}
            : { cullSessionId: input.cullSessionId }),
        });
        succeededIds.push(...result.succeededIds);
        if (input.cullSessionId !== undefined) {
          const succeeded = new Set(result.succeededIds);
          failedIds.push(...chunk.filter((id) => !succeeded.has(id)));
        }
      } catch {
        failedIds.push(...ids.slice(offset));
        break;
      }
    }
    return {
      deleted: succeededIds.length,
      succeededIds,
      failedIds,
      deletionBatchId,
    };
  },
  restoreDeleted: async (ids: number[], expectedDeletionBatchId: string) => {
    const succeededIds: number[] = [];
    let failed = 0;
    for (let offset = 0; offset < ids.length; offset += 1000) {
      const chunk = ids.slice(offset, offset + 1000);
      try {
        const result = await ipc.client.photos.restorePhotos({
          ids: chunk,
          expectedDeletionBatchId,
        });
        succeededIds.push(...result.succeededIds);
        failed += result.failed.length;
      } catch {
        failed += chunk.length;
      }
    }
    return { succeededIds, failed };
  },
  renamePhotos: (input: Parameters<typeof ipc.client.photos.renamePhotos>[0]) =>
    ipc.client.photos.renamePhotos(input),
  convertPhotos: (
    input: Parameters<typeof ipc.client.photos.convertPhotos>[0]
  ) => ipc.client.photos.convertPhotos(input),
};
