// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  type ComparisonPhoto,
  useCullComparison,
} from "@/hooks/use-cull-comparison";
import {
  canLinkComparison,
  comparisonOffset,
  comparisonZoomScale,
  FIT_COMPARISON_VIEW,
} from "@/utils/cull-comparison-view";

function photo(id: number, width = 6000, height = 4000): ComparisonPhoto {
  return { id, width, height, revision: "1" };
}

const detail = { mode: "pixels", scale: 4, x: 0.7, y: 0.25 } as const;

describe("cull comparison view", () => {
  it("links orientation and ratio only when dimensions are valid", () => {
    expect(canLinkComparison(photo(1), photo(2, 900, 600))).toBe(true);
    expect(canLinkComparison(photo(1), photo(2, 4000, 6000))).toBe(false);
    expect(canLinkComparison(photo(1), photo(2, 6000, 2000))).toBe(false);
    expect(canLinkComparison(photo(1), photo(2, 0, 4000))).toBe(false);
    expect(
      canLinkComparison(photo(1), photo(2, Number.POSITIVE_INFINITY, 4000))
    ).toBe(false);
    expect(comparisonOffset(0.9, 200, 300)).toBe(0);
    expect(comparisonOffset(0.9, 500, 300)).toBe(-100);
  });

  it("does not enlarge a high-DPI 1:1 view when zooming out", () => {
    expect(comparisonZoomScale(0.8, -1)).toBe(0.8);
    expect(comparisonZoomScale(0.8, 1)).toBeGreaterThan(0.8);
    expect(comparisonZoomScale(1, -1)).toBe(1);
    expect(comparisonZoomScale(12, 1)).toBe(12);
  });

  it("starts each new pair fitted until the user enables view lock", () => {
    const { result, rerender } = renderHook(
      ({ left, right }) => useCullComparison([left, right]),
      { initialProps: { left: photo(1), right: photo(2) } }
    );
    act(() => result.current.changeView(0, detail));
    rerender({ left: photo(1), right: photo(2) });
    expect(result.current.views).toEqual([detail, detail]);
    rerender({ left: photo(3), right: photo(4) });
    expect(result.current.views).toEqual([
      FIT_COMPARISON_VIEW,
      FIT_COMPARISON_VIEW,
    ]);
    act(() => {
      result.current.setKeep(true);
      result.current.changeView(0, detail);
    });
    rerender({ left: photo(5, 900, 600), right: photo(6) });
    expect(result.current.views).toEqual([detail, detail]);
    rerender({ left: photo(7, 4000, 6000), right: photo(8) });
    expect(result.current.keep).toBe("paused");
    expect(result.current.linked).toBe(false);
    expect(result.current.views).toEqual([
      FIT_COMPARISON_VIEW,
      FIT_COMPARISON_VIEW,
    ]);
    rerender({ left: photo(9), right: photo(10) });
    expect(result.current.keep).toBe("paused");
    expect(result.current.linked).toBe(true);
    expect(result.current.views).toEqual([
      FIT_COMPARISON_VIEW,
      FIT_COMPARISON_VIEW,
    ]);
  });

  it("preserves each side independently and resets both with Fit", () => {
    const { result, rerender } = renderHook(
      ({ left, right }) => useCullComparison([left, right]),
      { initialProps: { left: photo(1), right: photo(2) } }
    );
    act(() => result.current.setLink(false));
    act(() => {
      result.current.setKeep(true);
      result.current.changeView(0, detail);
    });
    rerender({ left: photo(3), right: photo(4) });
    expect(result.current.views).toEqual([detail, FIT_COMPARISON_VIEW]);
    act(() => result.current.reset());
    expect(result.current.views).toEqual([
      FIT_COMPARISON_VIEW,
      FIT_COMPARISON_VIEW,
    ]);
  });

  it("keeps a fixed or promoted reference in the free comparison", () => {
    const { result, rerender } = renderHook(
      ({ left, right }) => useCullComparison([left, right], true),
      { initialProps: { left: photo(1), right: photo(2) } }
    );
    act(() => result.current.changeView(0, detail, true));
    rerender({ left: photo(1), right: photo(3, 400, 600) });
    expect(result.current.views).toEqual([detail, FIT_COMPARISON_VIEW]);
    act(() => result.current.changeView(1, detail));
    rerender({ left: photo(3, 400, 600), right: photo(1) });
    expect(result.current.views).toEqual([detail, FIT_COMPARISON_VIEW]);
  });
});
