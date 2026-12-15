import { ArrowLeft, ArrowRight, CircleHelp, Hand, Pointer } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import "./inspiration.css";

export function useGestureGuide(kind: "gallery" | "space") {
  const storageKey = `inspiration.guide.${kind}`;
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(storageKey) !== "seen";
    } catch {
      return true;
    }
  });
  const trigger = useRef<HTMLButtonElement>(null);
  const overlay = useRef<HTMLButtonElement>(null);
  const dismiss = useCallback(() => {
    setOpen(false);
    try {
      localStorage.setItem(storageKey, "seen");
    } catch {
      /* Only remember for this visit. */
    }
    if (document.activeElement === overlay.current) {
      trigger.current?.focus({ preventScroll: true });
    }
  }, [storageKey]);
  useEffect(() => {
    if (!open) {
      return;
    }
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      const rect = overlay.current?.getBoundingClientRect();
      if (
        kind === "gallery" &&
        (!rect || rect.top >= window.innerHeight || rect.bottom <= 0)
      ) {
        return;
      }
      event.preventDefault();
      dismiss();
    }
    document.addEventListener("keydown", onEscape, true);
    return () => document.removeEventListener("keydown", onEscape, true);
  }, [open, dismiss, kind]);
  return {
    open,
    kind,
    dismiss,
    trigger,
    overlay,
    replay: () => {
      setOpen(true);
      requestAnimationFrame(() => {
        overlay.current?.scrollIntoView({ block: "center" });
        overlay.current?.focus({ preventScroll: true });
      });
    },
  };
}

type Guide = ReturnType<typeof useGestureGuide>;
export function GuideHelp({ guide }: { guide: Guide }) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          aria-label={t("inspiration.help")}
          className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
          data-testid={`${guide.kind}-help`}
          onClick={guide.replay}
          ref={guide.trigger}
          type="button"
        >
          <CircleHelp size={16} />
        </button>
      </TooltipTrigger>
      <TooltipContent>{t("inspiration.help")}</TooltipContent>
    </Tooltip>
  );
}

export function GestureGuide({ guide }: { guide: Guide }) {
  const { t } = useTranslation();
  if (!guide.open) {
    return null;
  }
  const gallery = guide.kind === "gallery";
  return (
    <button
      className="inspiration-guide"
      data-testid={`${guide.kind}-guide`}
      onClick={guide.dismiss}
      ref={guide.overlay}
      type="button"
    >
      <span
        aria-hidden="true"
        className="flex items-center justify-center gap-5"
      >
        {gallery ? (
          <>
            <ArrowLeft size={16} />
            <Hand className="inspiration-swipe" size={27} />
            <ArrowRight size={16} />
          </>
        ) : (
          <Pointer className="inspiration-tap" size={28} />
        )}
      </span>
      <span className="max-w-full font-medium text-[14px]">
        {t(gallery ? "inspiration.swipe" : "inspiration.pick")}
      </span>
      <span className="max-w-full text-[12px] text-white/95">
        {t(gallery ? "inspiration.visit" : "inspiration.returnHint")}
      </span>
      <span className="mt-1 rounded-full border border-white/60 bg-white/10 px-4 py-1 text-[12px]">
        {t("inspiration.gotIt")}
      </span>
    </button>
  );
}
