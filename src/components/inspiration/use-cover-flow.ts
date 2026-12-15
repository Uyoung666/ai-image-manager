import { animate, useMotionValue, useMotionValueEvent } from "motion/react";
import {
  type PointerEvent,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useReducedMotion } from "@/hooks/use-reduced-motion";

interface Gesture {
  id: number;
  moved: boolean;
  origin: number;
  startX: number;
  width: number;
}

export function useCoverFlow(initial: number, dismissGuide?: () => void) {
  const appReduced = useReducedMotion();
  const reduced =
    useMediaQuery("(prefers-reduced-motion: reduce)") || appReduced;
  const dismissOnWheel = useEffectEvent(() => dismissGuide?.());
  const strip = useRef<HTMLDivElement>(null);
  const [radius, setRadius] = useState(2);
  const cursor = useMotionValue(initial);
  const [center, setCenter] = useState(initial);
  const destination = useRef(initial);
  const gesture = useRef<Gesture | null>(null);
  const ignoreClick = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Move the window of rendered covers only when crossing a card boundary.
  useMotionValueEvent(cursor, "change", (value) =>
    setCenter(Math.round(value))
  );

  const settle = useCallback(
    (index: number) => {
      clearTimeout(timer.current);
      destination.current = index;
      if (reduced) {
        cursor.jump(index);
        return;
      }
      animate(cursor, index, { duration: 0.42, ease: [0.22, 1, 0.36, 1] });
    },
    [cursor, reduced]
  );

  useEffect(() => {
    const node = strip.current;
    if (!node) {
      return;
    }
    const observer = new ResizeObserver(([entry]) =>
      setRadius(entry.contentRect.width < 560 ? 1 : 2)
    );
    observer.observe(node);
    function wheel(event: WheelEvent) {
      if (
        !node ||
        event.ctrlKey ||
        Math.abs(event.deltaX) <= Math.abs(event.deltaY) ||
        gesture.current
      ) {
        return;
      }
      event.preventDefault();
      dismissOnWheel();
      const step =
        event.deltaMode === 0 ? event.deltaX : Math.sign(event.deltaX) * 120;
      const amount =
        step /
        Math.max(
          100,
          node.querySelector<HTMLButtonElement>('[aria-current="true"]')
            ?.offsetWidth ?? 160
        );
      cursor.stop();
      cursor.set(cursor.get() + amount);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => settle(Math.round(cursor.get())), 110);
    }
    node.addEventListener("wheel", wheel, { passive: false });
    return () => {
      clearTimeout(timer.current);
      observer.disconnect();
      node.removeEventListener("wheel", wheel);
      cursor.stop();
    };
  }, [cursor, settle]);

  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || gesture.current) {
      return;
    }
    ignoreClick.current = false;
    const node = event.currentTarget;
    gesture.current = {
      id: event.pointerId,
      startX: event.clientX,
      origin: cursor.get(),
      width:
        node.querySelector<HTMLButtonElement>('[aria-current="true"]')
          ?.offsetWidth || 160,
      moved: false,
    };
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const drag = gesture.current;
    if (!drag || event.pointerId !== drag.id) {
      return;
    }
    const distance = drag.startX - event.clientX;
    if (!drag.moved) {
      if (Math.abs(distance) < 6) {
        return;
      }
      event.currentTarget.setPointerCapture(event.pointerId);
      clearTimeout(timer.current);
      cursor.stop();
      drag.moved = true;
      dismissGuide?.();
      ignoreClick.current = true;
    }
    cursor.set(drag.origin + distance / drag.width);
  }
  function end(event: PointerEvent<HTMLDivElement>) {
    const drag = gesture.current;
    if (!drag || event.pointerId !== drag.id) {
      return;
    }
    gesture.current = null;
    if (!drag.moved) {
      return;
    }
    const velocity =
      reduced || event.type !== "pointerup" ? 0 : cursor.getVelocity();
    const drift = Math.max(-1, Math.min(1, velocity * 0.09));
    settle(Math.round(cursor.get() + drift));
  }

  return {
    strip,
    center,
    cursor,
    radius,
    reduced,
    settle,
    ignoreClick,
    step: (delta: number) =>
      settle(
        (cursor.isAnimating()
          ? destination.current
          : Math.round(cursor.get())) + delta
      ),
    handlers: {
      onPointerDown: start,
      onPointerMove: move,
      onPointerUp: end,
      onPointerCancel: end,
      onLostPointerCapture: end,
      onPointerLeave: (event: PointerEvent<HTMLDivElement>) => {
        if (!gesture.current?.moved) {
          end(event);
        }
      },
    },
  };
}
