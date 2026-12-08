import { ipc } from "@/ipc/manager";

export type PhotoSearchParams = Parameters<
  typeof ipc.client.photos.searchCompound
>[0];

/** Pass the selected source and cursor through together across search pages. */
export async function searchPhotos(params: PhotoSearchParams) {
  const started = performance.now();
  const response = await ipc.client.photos.searchCompound({
    ...params,
    requestId: params.requestId ?? crypto.randomUUID(),
  });
  if (response.diagnostics) {
    response.diagnostics.timings.ipcMs = performance.now() - started;
  }
  return response;
}

export function cancelPhotoSearch(requestId: string) {
  return ipc.client.photos.cancelSearch({ requestId });
}
