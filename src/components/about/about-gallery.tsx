import { useLocation, useNavigate } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { type MotionValue, useTransform } from "motion/react";
import { button as MotionButton } from "motion/react-m";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  GestureGuide,
  GuideHelp,
  useGestureGuide,
} from "@/components/inspiration/gesture-guide";
import { Cover, SiteHint, useVisitSite } from "@/components/inspiration/site";
import { useCoverFlow } from "@/components/inspiration/use-cover-flow";
import { siteAt, sites } from "@/content/inspiration";
import { useBrowseSession } from "@/contexts/BrowseSessionContext";

function FlowCover({
  index,
  flow,
  hint,
  guided,
}: {
  index: number;
  flow: ReturnType<typeof useCoverFlow>;
  hint: string;
  guided: boolean;
}) {
  const { t } = useTranslation();
  const visit = useVisitSite();
  const site = siteAt(index);
  const active = flow.center === index;
  const buffered = Math.abs(flow.center - index) > flow.radius;
  const style = useCoverStyle(flow.cursor, index, flow.radius, flow.reduced);
  return (
    <SiteHint preview={!active} site={site}>
      <MotionButton
        aria-current={active ? "true" : undefined}
        aria-describedby={active ? hint : undefined}
        aria-hidden={buffered}
        aria-label={t(active ? "inspiration.open" : "inspiration.show", {
          name: site.name,
        })}
        className="about-gallery-card"
        data-site={site.id}
        inert={guided}
        onClick={(event) => {
          if (event.detail > 0 && flow.ignoreClick.current) {
            return;
          }
          if (active) {
            visit(site);
          } else {
            flow.settle(index);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            flow.step(event.key === "ArrowLeft" ? -1 : 1);
          }
        }}
        style={style}
        tabIndex={active ? 0 : -1}
        type="button"
      >
        <Cover site={site} />
      </MotionButton>
    </SiteHint>
  );
}

function useCoverStyle(
  cursor: MotionValue<number>,
  index: number,
  radius: number,
  reduced: boolean
) {
  const delta = useTransform(cursor, (value) => index - value);
  const distance = useTransform(delta, Math.abs);
  const x = useTransform(
    delta,
    [-3, -2, -1, 0, 1, 2, 3],
    ["-224%", "-162%", "-94%", "0%", "94%", "162%", "224%"]
  );
  const scale = useTransform(distance, [0, 1, 2, 3], [1, 0.86, 0.72, 0.62]);
  const rotation = useTransform(
    delta,
    [-2, -1, 0, 1, 2],
    [-38, -24, 0, 24, 38]
  );
  const filter = useTransform(
    distance,
    [0, 1, 2],
    [
      "brightness(1) blur(0px)",
      "brightness(0.85) blur(0.5px)",
      "brightness(0.65) blur(1.5px)",
    ]
  );
  const opacity = useTransform(distance, [radius, radius + 0.7], [1, 0]);
  const zIndex = useTransform(distance, (d) => Math.round(100 - d * 20));
  return {
    x,
    scale,
    rotateY: reduced ? 0 : rotation,
    filter: reduced ? "none" : filter,
    opacity,
    zIndex,
    transformPerspective: 750,
  };
}

export function AboutGallery() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { getSession, saveSession } = useBrowseSession();
  // The layout switch can mount About twice. Scope restoration to the history entry.
  const entry = useLocation({ select: (location) => location.state.__TSR_key });
  const sessionKey = `/settings/about/${entry}`;
  const [saved] = useState(() => getSession(sessionKey).lastClickedIdx);
  const [initial] = useState(() =>
    saved >= 0 ? saved : Math.floor(Math.random() * sites.length)
  );
  const guide = useGestureGuide("gallery");
  const flow = useCoverFlow(initial, guide.open ? guide.dismiss : undefined);
  const { strip, center, radius } = flow;
  const current = siteAt(center);
  const visit = useVisitSite();
  const hint = useId();
  const more = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (saved >= 0) {
      more.current?.focus({ preventScroll: true });
    }
  }, [saved]);
  useLayoutEffect(() => {
    const row = strip.current;
    if (row?.contains(document.activeElement)) {
      row
        .querySelector<HTMLButtonElement>(`[data-site="${current.id}"]`)
        ?.focus({ preventScroll: true });
    }
  }, [strip, current.id]);

  return (
    <section
      aria-label={t("aboutGalleryTitle")}
      className="about-gallery-section"
      data-reduced-motion={flow.reduced}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-muted-foreground">
        <div className="flex min-w-0 items-center gap-1">
          <h3 className="font-medium text-[12px]">{t("aboutGalleryTitle")}</h3>
          <GuideHelp guide={guide} />
        </div>
        <button
          className="inline-flex cursor-pointer items-center gap-1 rounded-sm py-1 text-[12px] hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
          data-testid="inspiration-more"
          onClick={() => {
            if (guide.open) {
              guide.dismiss();
            }
            saveSession(sessionKey, { lastClickedIdx: sites.indexOf(current) });
            navigate({
              to: "/inspiration",
              state: { inspirationFromAbout: true },
            });
          }}
          ref={more}
          type="button"
        >
          {t("inspiration.more")} <ArrowRight aria-hidden="true" size={13} />
        </button>
      </div>
      <span className="sr-only" id={hint}>
        {t("inspiration.keys")}
      </span>
      <div
        className="about-gallery"
        data-testid="about-gallery"
        ref={strip}
        {...flow.handlers}
      >
        <GestureGuide guide={guide} />
        {Array.from(
          { length: radius * 2 + 3 },
          (_, i) => center - radius - 1 + i
        ).map((index) => (
          <FlowCover
            flow={flow}
            guided={guide.open}
            hint={hint}
            index={index}
            key={index}
          />
        ))}
      </div>
      <div aria-live="polite" className="flex min-w-0 justify-center">
        <SiteHint site={current}>
          <button
            className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-sm font-medium text-[13px] text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-primary"
            data-testid="inspiration-current"
            onClick={() => visit(current)}
            type="button"
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {current.name}
            </span>
            <ArrowUpRight
              aria-hidden="true"
              className="shrink-0 text-muted-foreground"
              size={14}
            />
          </button>
        </SiteHint>
      </div>
    </section>
  );
}
