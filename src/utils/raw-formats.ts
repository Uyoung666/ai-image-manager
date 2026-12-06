export const RAW_EXTENSIONS = new Set([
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

const EXTENSION = /\.[^.\\/]+$/;

export function isRawImagePath(filePath: string): boolean {
  const extension = EXTENSION.exec(filePath)?.[0];
  return extension !== undefined && RAW_EXTENSIONS.has(extension.toLowerCase());
}
