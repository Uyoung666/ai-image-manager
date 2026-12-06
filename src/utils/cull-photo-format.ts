export function isCullPhoto(filename: string): boolean {
  return !filename.toLowerCase().endsWith(".gif");
}

export function cullSourceStatusKey(
  count: number | undefined,
  failed: boolean
) {
  if (failed) {
    return "cullCreateSessionFailed";
  }
  if (count === undefined) {
    return "loading";
  }
  return count === 0 ? "cullNoEligiblePhotos" : "cullEligibleSelected";
}
