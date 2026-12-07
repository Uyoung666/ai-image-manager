import { useCallback, useEffect, useRef, useState } from "react";
import { prefersReducedMotion, useGifPreference } from "./use-gif-preferences";
import { useReducedMotion } from "./use-reduced-motion";

let releaseCurrent: (() => void) | undefined;

export function useGifHover(url: string, eligible: boolean) {
  const reduceMotion = useReducedMotion();
  const enabled = useGifPreference("hover") && eligible && !reduceMotion;
  const [activeUrl, setActiveUrl] = useState("");
  const [ready, setReady] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stop = useCallback(() => {
    clearTimeout(timer.current);
    setActiveUrl("");
    setReady(false);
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
    return () => {
      stop();
      window.removeEventListener("scroll", abort, true);
      window.removeEventListener("blur", abort);
    };
  }, [enabled, stop, url]);
  return {
    src: enabled && url === activeUrl ? activeUrl : "",
    ready: enabled && url === activeUrl && ready,
    onLoad: () => setReady(true),
    start(pointerType: string) {
      if (
        !(enabled && url && pointerType === "mouse") ||
        prefersReducedMotion()
      ) {
        return;
      }
      releaseCurrent?.();
      releaseCurrent = stop;
      timer.current = setTimeout(() => setActiveUrl(url), 300);
    },
    stop,
  };
}
