import {
  createFileRoute,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { ArrowDownRight, ArrowLeft, Check } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  GestureGuide,
  GuideHelp,
  useGestureGuide,
} from "@/components/inspiration/gesture-guide";
import { SiteCard } from "@/components/inspiration/site";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  type Category,
  type Collection,
  categories,
  collections,
  sites,
} from "@/content/inspiration";
import { useReducedMotion } from "@/hooks/use-reduced-motion";

function useReturnToAbout(guided: boolean) {
  const router = useRouter();
  const navigate = useNavigate();
  const fromAbout = useLocation({
    select: (location) => location.state.inspirationFromAbout,
  });
  const back = useCallback(() => {
    if (fromAbout && router.history.canGoBack()) {
      router.history.back();
      return;
    }
    navigate({ to: "/settings/about", replace: true });
  }, [fromAbout, navigate, router]);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!guided && event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        back();
      }
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [back, guided]);
  return back;
}

function CollectionCard({
  item,
  selected,
  onSelect,
}: {
  item: (typeof collections)[number];
  selected: boolean;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  return (
    <button
      aria-pressed={selected}
      className="inspiration-card relative isolate flex min-h-28 min-w-0 cursor-pointer items-end justify-between gap-2 overflow-hidden rounded-xl bg-neutral-700 p-4 text-left font-semibold text-[17px] text-white [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-4 aria-pressed:ring-2 aria-pressed:ring-primary aria-pressed:ring-offset-2 aria-pressed:ring-offset-background"
      data-collection={item.id}
      onClick={onSelect}
      type="button"
    >
      {!failed && (
        // biome-ignore lint/a11y/noNoninteractiveElementInteractions: Handles local image failure.
        <img
          alt=""
          className="absolute inset-0 -z-20 size-full object-cover"
          draggable={false}
          height={480}
          onError={() => setFailed(true)}
          src={item.cover}
          width={960}
        />
      )}
      <span className="absolute inset-0 -z-10 bg-linear-to-t from-black/85 via-black/20 to-transparent" />
      {t(`inspiration.collection.${item.id}`)}
      {selected ? (
        <Check aria-hidden="true" className="shrink-0" size={18} />
      ) : (
        <ArrowDownRight aria-hidden="true" className="shrink-0" size={18} />
      )}
    </button>
  );
}

export function InspirationPage() {
  const { t } = useTranslation();
  const reduced = useReducedMotion();
  const guide = useGestureGuide("space");
  const back = useReturnToAbout(guide.open);
  const [filter, setFilter] = useState<Category | Collection>("all");
  const results = useRef<HTMLHeadingElement>(null);
  const current = collections.find((item) => item.id === filter);
  const visible = sites.filter(
    (site) =>
      filter === "all" ||
      site.collections.some((key) => key === filter) ||
      site.categories.some((key) => key === filter)
  );
  function choose(id: Collection) {
    setFilter(filter === id ? "all" : id);
    results.current?.focus({ preventScroll: true });
    results.current?.scrollIntoView({ block: "start" });
  }
  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground [overflow-wrap:anywhere]"
      data-reduced-motion={reduced}
      data-surface="page"
      data-testid="inspiration-page"
    >
      <div className="shrink-0" data-surface="toolbar">
        <div className="mx-auto w-full max-w-[1144px] px-5 sm:px-9 lg:px-12">
          <header className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-border/60 border-b py-3 text-[13px]">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-secondary px-3 py-1.5 font-medium text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary"
                  data-testid="inspiration-back"
                  onClick={back}
                  type="button"
                >
                  <ArrowLeft aria-hidden="true" size={15} />
                  {t("inspiration.back")}
                </button>
              </TooltipTrigger>
              <TooltipContent>{t("inspiration.back")} · Esc</TooltipContent>
            </Tooltip>
            <div className="flex min-w-0 items-center gap-2">
              <span className="font-medium">{t("inspiration.title")}</span>
              <GuideHelp guide={guide} />
            </div>
          </header>
        </div>
      </div>
      <div
        className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain"
        data-testid="inspiration-scroll"
      >
        <div className="mx-auto max-w-[1144px] px-5 pb-14 sm:px-9 lg:px-12">
          <div className="pt-7 pb-6 sm:pt-10 sm:pb-8">
            <h1 className="font-semibold text-[clamp(26px,3.5vw,40px)] tracking-tight">
              {t("inspiration.heading")}
            </h1>
            <p className="mt-2 text-[14px] text-muted-foreground">
              {t("inspiration.intro")}
            </p>
          </div>
          <section aria-labelledby="featured">
            <h2 className="mb-3 font-semibold text-[16px]" id="featured">
              {t("inspiration.featured")}
            </h2>
            <div className="relative isolate">
              <GestureGuide guide={guide} />
              <div
                className="inspiration-collections grid gap-3 sm:gap-4"
                inert={guide.open}
              >
                {collections.map((item) => (
                  <CollectionCard
                    item={item}
                    key={item.id}
                    onSelect={() => choose(item.id)}
                    selected={filter === item.id}
                  />
                ))}
              </div>
            </div>
          </section>
          <section aria-labelledby="explore" className="mt-9">
            <h2
              aria-live="polite"
              className="mb-3 scroll-mt-5 font-semibold text-[16px] outline-none"
              id="explore"
              ref={results}
              tabIndex={-1}
            >
              {current
                ? t(`inspiration.collection.${current.id}`)
                : t("inspiration.browse")}
            </h2>
            <div className="mb-4 flex min-w-0 gap-1 overflow-x-auto overscroll-x-contain py-1">
              {categories.map((id) => (
                <button
                  aria-pressed={id === filter}
                  className="shrink-0 cursor-pointer rounded-full px-3.5 py-1.5 font-medium text-[13px] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary focus-visible:-outline-offset-2 aria-pressed:bg-foreground aria-pressed:text-background"
                  data-category={id}
                  key={id}
                  onClick={() => {
                    if (guide.open) {
                      guide.dismiss();
                    }
                    setFilter(id);
                  }}
                  type="button"
                >
                  {t(`inspiration.category.${id}`)}
                </button>
              ))}
            </div>
            <div
              className="inspiration-grid grid gap-x-4 gap-y-7 sm:gap-x-5"
              data-testid="inspiration-sites"
            >
              {visible.map((site) => (
                <SiteCard key={site.id} site={site} />
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

export const Route = createFileRoute("/inspiration")({
  component: InspirationPage,
});
