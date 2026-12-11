import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { gifFrameAt } from "@/utils/gif-timeline";
import { prefersReducedMotion, useGifPreference } from "./use-gif-preferences";

interface PlaybackState {
  duration: number;
  failed: boolean;
  playing: boolean;
  ready: boolean;
  time: number;
}

const initialState: PlaybackState = {
  duration: 0,
  failed: false,
  playing: false,
  ready: false,
  time: 0,
};

function paintFrame(target: HTMLCanvasElement | null, frame: VideoFrame) {
  try {
    const context = target?.getContext("2d");
    if (!(target && context)) {
      return false;
    }
    if (
      target.width !== frame.displayWidth ||
      target.height !== frame.displayHeight
    ) {
      target.width = frame.displayWidth;
      target.height = frame.displayHeight;
    }
    context.clearRect(0, 0, target.width, target.height);
    context.drawImage(frame, 0, 0);
    return true;
  } finally {
    frame.close();
  }
}

function subscribeMotion(listener: () => void) {
  const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  query?.addEventListener?.("change", listener);
  return () => query?.removeEventListener?.("change", listener);
}

export function useGifPlayer(url: string, autoAllowed: boolean) {
  const [visible, setVisible] = useState(!document.hidden);
  useEffect(() => {
    const onVisibility = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  const autoplay = useGifPreference("autoplay");
  const defaultLoop = useGifPreference("loop");
  const [requested, setRequested] = useState("");
  const [loopOverride, setLoopOverride] = useState<{
    url: string;
    enabled: boolean;
  }>();
  const [state, setState] = useState({ url: "", ...initialState });
  const canvas = useRef<HTMLCanvasElement>(null);
  const control = useRef<{
    seek: (time: number) => void;
    toggle: () => void;
  } | null>(null);
  const loop = loopOverride?.url === url ? loopOverride.enabled : defaultLoop;
  const loopRef = useRef(loop);
  useEffect(() => {
    loopRef.current = loop;
  }, [loop]);
  const reduced = useSyncExternalStore(
    subscribeMotion,
    prefersReducedMotion,
    () => false
  );
  useEffect(() => {
    if (requested && requested !== url) {
      setRequested("");
    }
  }, [requested, url]);
  const shouldStart =
    visible && ((autoplay && autoAllowed && !reduced) || requested === url);

  useEffect(() => {
    if (!(url && shouldStart)) {
      return;
    }

    let data = { ...initialState, playing: true };
    let ends: number[] = [];
    let requestedFrame = -1;
    let busy = false;
    let lastTick: number | undefined;
    let animation = 0;
    let lastPublished = -100;
    let worker: Worker;
    const publish = () => setState({ url, ...data });
    const render = () => {
      if (!busy && ends.length) {
        const index = gifFrameAt(ends, data.time);
        if (index !== requestedFrame) {
          busy = true;
          requestedFrame = index;
          worker.postMessage({ index });
        }
      }
    };
    const tick = (now: number) => {
      if (!data.playing) {
        return;
      }
      data.time += lastTick === undefined ? 0 : now - lastTick;
      lastTick = now;
      if (data.time >= data.duration) {
        if (loopRef.current) {
          data.time %= data.duration;
        } else {
          data.time = data.duration;
          data.playing = false;
        }
      }
      render();
      if (!data.playing || now - lastPublished >= 80) {
        lastPublished = now;
        publish();
      }
      if (data.playing) {
        animation = requestAnimationFrame(tick);
      }
    };
    const stopClock = () => {
      cancelAnimationFrame(animation);
      lastTick = undefined;
    };
    const fail = () => {
      stopClock();
      worker?.terminate();
      data = { ...initialState, failed: true };
      control.current = null;
      publish();
    };
    control.current = {
      toggle() {
        stopClock();
        data.playing = !data.playing;
        if (data.playing && data.time >= data.duration) {
          data.time = 0;
        }
        if (data.playing && ends.length) {
          animation = requestAnimationFrame(tick);
        }
        publish();
      },
      seek(time) {
        data.time = Math.max(0, Math.min(time, data.duration));
        lastTick = undefined;
        render();
        publish();
      },
    };
    publish();
    try {
      worker = new Worker(
        new URL("../utils/gif-playback.worker.ts", import.meta.url),
        { type: "module" }
      );
      worker.onmessage = (
        event: MessageEvent<
          | { type: "ready"; ends: number[] }
          | { type: "frame"; index: number; image: VideoFrame }
          | { type: "error" }
        >
      ) => {
        const message = event.data;
        if (message.type === "error") {
          fail();
        } else if (message.type === "ready") {
          ends = message.ends;
          data.duration = ends.at(-1) ?? 0;
          render();
          if (data.playing && ends.length > 1) {
            animation = requestAnimationFrame(tick);
          } else {
            data.playing = false;
          }
        } else {
          if (!paintFrame(canvas.current, message.image)) {
            fail();
            return;
          }
          busy = false;
          if (!data.ready) {
            data.ready = true;
            publish();
          }
          render();
        }
      };
      worker.onerror = fail;
      worker.onmessageerror = fail;
      worker.postMessage({ url });
    } catch {
      fail();
    }
    return () => {
      if (worker) {
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
      }
      control.current = null;
      stopClock();
      worker?.terminate();
    };
  }, [shouldStart, url]);

  const toggle = useCallback(() => {
    if (control.current) {
      control.current.toggle();
    } else {
      setRequested(url);
    }
  }, [url]);

  return {
    ...(state.url === url && shouldStart ? state : initialState),
    canvas,
    loop,
    seek: (time: number) => control.current?.seek(time),
    setLoop: (enabled: boolean) => setLoopOverride({ url, enabled }),
    toggle,
  };
}
