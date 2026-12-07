import type { Metadata, Sharp } from "sharp";

export function gifMetadata(metadata: Metadata): {
  animationDurationMs?: number | null;
  animationFrameCount?: number;
  animationLoopCount?: number | null;
};
export function gifEmbeddingDecoders(
  input: string | Buffer,
  metadata: Metadata
): Promise<Sharp[] | null>;
export function gifFrameDelay(delay: number): number;
export function gifSamplePages(count: number, delays?: number[]): number[];
export function gifCoverPage(
  input: string | Buffer,
  metadata: Metadata
): Promise<number>;
