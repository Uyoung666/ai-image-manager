export function idBatches<T>(ids: readonly T[]): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < ids.length; i += 500) {
    batches.push(ids.slice(i, i + 500));
  }
  return batches;
}

export async function cleanThumbnails(
  paths: string[],
  remove: (path: string) => Promise<void>
) {
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, paths.length) }, async () => {
      while (cursor < paths.length) {
        try {
          await remove(paths[cursor++]);
        } catch {
          console.warn("[Library] Thumbnail cleanup deferred");
        }
      }
    })
  );
}
