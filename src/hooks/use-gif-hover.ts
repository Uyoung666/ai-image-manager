import { useCallback, useEffect, useRef, useState } from "react";
import { isLibrarySourceUnavailable } from "@/components/LibraryPhotoStatus";
import type { Photo } from "@/types/photo";
import { prefersReducedMotion, useGifPreference } from "./use-gif-preferences";
import { useReducedMotion } from "./use-reduced-motion";

let releaseCurrent: (() => void) | undefined;

export function canHoverGif({
  animationFrameCount,
  fileSize,
  height,
  sourceStatus,
  width,
}: Pick<Photo, "animationFrameCount" | "height" | "sourceStatus" | "width"> & {
  fileSize?: number;
}) {
  const frames = animationFrameCount ?? 0;
  const pixels = width * height;
  return (
    frames > 1 &&
    !isLibrarySourceUnavailable(sourceStatus) &&
    fileSize !== undefined &&
    fileSize > 0 &&
    fileSize <= 30 * 1024 ** 2 &&
    width > 0 &&
    height > 0 &&
    pixels <= 4_000_000 &&
    pixels * frames <= 100_000_000
  );
}

export function useGifHover(
  url: string,
  eligible: boolean,
  cancelOnInput = false
) {
  const reduceMotion = useReducedMotion();
  const enabled = useGifPreference("hover") && eligible && !reduceMotion;
  const [preview, setPreview] = useState<{
    id: number;
    ready: boolean;
    url: string;
  }>();
  const generation = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stop = useCallback(() => {
    generation.current++;
    clearTimeout(timer.current);
    setPreview(undefined);
    if (releaseCurrent === stop) {
      releaseCurrent = undefined;
    }
  }, []);
  useEffect(() => {
    if (!(enabled && url)) {
      return;
    }
    const abort = () => {
      if (releaseCurrent === stop) {
        stop();
      }
    };
    // Capture scroll events from the gallery's internal scroll container.
    window.addEventListener("scroll", abort, { capture: true, passive: true });
    window.addEventListener("blur", abort);
    document.addEventListener("visibilitychange", abort);
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const onMotionChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        abort();
      }
    };
    motion?.addEventListener?.("change", onMotionChange);
    if (cancelOnInput) {
      window.addEventListener("keydown", abort, true);
      window.addEventListener("input", abort, true);
      window.addEventListener("compositionstart", abort, true);
    }
    return () => {
      stop();
      window.removeEventListener("scroll", abort, true);
      window.removeEventListener("blur", abort);
      document.removeEventListener("visibilitychange", abort);
      motion?.removeEventListener?.("change", onMotionChange);
      if (cancelOnInput) {
        window.removeEventListener("keydown", abort, true);
        window.removeEventListener("input", abort, true);
        window.removeEventListener("compositionstart", abort, true);
      }
    };
  }, [cancelOnInput, enabled, stop, url]);
  const active = enabled && preview?.url === url ? preview : undefined;
  return {
    src: active?.url ?? "",
    ready: active?.ready ?? false,
    onLoad() {
      if (active?.id === generation.current) {
        setPreview({ ...active, ready: true });
      }
    },
    onError() {
      if (active?.id === generation.current) {
        stop();
        return true;
      }
      return false;
    },
    start(pointerType: string) {
      if (
        !(enabled && url && pointerType === "mouse") ||
        releaseCurrent === stop ||
        document.hidden ||
        prefersReducedMotion()
      ) {
        return;
      }
      releaseCurrent?.();
      releaseCurrent = stop;
      const id = ++generation.current;
      timer.current = setTimeout(() => {
        if (id === generation.current) {
          if (document.hidden || prefersReducedMotion()) {
            stop();
          } else {
            setPreview({ id, ready: false, url });
          }
        }
      }, 300);
    },
    stop,
  };
}
