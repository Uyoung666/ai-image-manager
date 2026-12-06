import { useRef, useState } from "react";
import type { ImageArea } from "@/utils/browse-image";
import {
  type ComparisonSide,
  type ComparisonView,
  canLinkComparison,
  comparisonZoomScale,
  FIT_COMPARISON_VIEW,
} from "@/utils/cull-comparison-view";

export interface ComparisonPhoto extends ImageArea {
  id: number;
  revision: string;
}

type Pair = [ComparisonPhoto | undefined, ComparisonPhoto | undefined];
type Views = [ComparisonView, ComparisonView];
type KeepMode = "off" | "on" | "paused";
const FIT: Views = [FIT_COMPARISON_VIEW, FIT_COMPARISON_VIEW];

function samePhoto(a?: ComparisonPhoto, b?: ComparisonPhoto) {
  return a?.id === b?.id && a?.revision === b?.revision;
}

export function useCullComparison(pair: Pair, free = false) {
  const [previous, setPrevious] = useState(pair);
  const [views, setViews] = useState(FIT);
  const [keep, setKeep] = useState<KeepMode>("off");
  const [link, setLink] = useState(true);
  const [active, setActive] = useState<ComparisonSide>(0);
  const effectiveScale = useRef<[number, number]>([1, 1]);
  const compatible = canLinkComparison(...pair);
  const linked = link && compatible;

  if (!(samePhoto(previous[0], pair[0]) && samePhoto(previous[1], pair[1]))) {
    setPrevious(pair);
    const canKeep =
      compatible &&
      canLinkComparison(previous[0], pair[0]) &&
      canLinkComparison(previous[1], pair[1]);
    const fixedReference = free && samePhoto(previous[0], pair[0]);
    const promotedReference = free && samePhoto(previous[1], pair[0]);
    if (keep === "on" && !canKeep) {
      setKeep("paused");
    }
    if (fixedReference) {
      setViews([views[0], keep === "on" && canKeep ? views[1] : FIT[1]]);
    } else if (promotedReference) {
      setViews([views[1], FIT[1]]);
    } else if (!(keep === "on" && canKeep)) {
      setViews(FIT);
    }
  }

  function changeView(
    side: ComparisonSide,
    view: ComparisonView,
    solo = false
  ) {
    setViews((current) => {
      if (linked && !solo) {
        return [view, view];
      }
      return side === 0 ? [view, current[1]] : [current[0], view];
    });
  }

  function zoomBy(direction: number) {
    const view = views[active];
    const current =
      view.mode === "pixels" ? effectiveScale.current[active] : view.scale;
    const scale = comparisonZoomScale(current, direction);
    if (scale === current) {
      return;
    }
    changeView(
      active,
      scale === 1 ? FIT_COMPARISON_VIEW : { ...view, mode: "zoom", scale }
    );
  }

  return {
    active,
    changeView,
    compatible,
    keep,
    linked,
    reset: () => setViews(FIT),
    setActive,
    setEffectiveScale: (side: ComparisonSide, scale: number) => {
      effectiveScale.current[side] = scale;
    },
    setKeep: (enabled: boolean) => setKeep(enabled ? "on" : "off"),
    setLink,
    views,
    zoomBy,
  };
}
