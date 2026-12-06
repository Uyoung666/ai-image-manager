import type { ImageArea } from "@/utils/browse-image";

export type ComparisonSide = 0 | 1;

export interface ComparisonView {
  mode: "fit" | "zoom" | "pixels";
  scale: number;
  x: number;
  y: number;
}

export const FIT_COMPARISON_VIEW: ComparisonView = {
  mode: "fit",
  scale: 1,
  x: 0.5,
  y: 0.5,
};

export function canLinkComparison(a?: ImageArea, b?: ImageArea): boolean {
  return Boolean(
    a &&
      b &&
      [a.width, a.height, b.width, b.height].every(
        (value) => Number.isFinite(value) && value > 0
      ) &&
      Math.sign(a.width - a.height) === Math.sign(b.width - b.height) &&
      Math.abs(a.width / a.height - b.width / b.height) < 0.02
  );
}

export function comparisonZoomScale(
  current: number,
  direction: number,
  steps = 1
) {
  return Math.max(
    Math.min(1, current),
    Math.min(Math.max(8, current), current * 1.15 ** (direction * steps))
  );
}

export function comparisonOffset(center: number, size: number, area: number) {
  if (size <= area) {
    return 0;
  }
  const limit = (size - area) / 2;
  return Math.min(limit, Math.max(-limit, (0.5 - center) * size));
}
