import { useSyncExternalStore } from "react";

export const gifPreferences = ["hover", "autoplay", "loop"] as const;
type GifPreference = (typeof gifPreferences)[number];
const listeners = new Set<() => void>();
const prefix = "gif-playback.";

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function useGifPreference(key: GifPreference) {
  return useSyncExternalStore(
    subscribe,
    () => readGifPreference(key),
    () => true
  );
}

export function readGifPreference(key: GifPreference) {
  try {
    return window.localStorage.getItem(prefix + key) !== "false";
  } catch {
    return true;
  }
}

export function setGifPreference(key: GifPreference, enabled: boolean) {
  localStorage.setItem(prefix + key, String(enabled));
  for (const listener of listeners) {
    listener();
  }
}

export function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
}
