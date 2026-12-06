import { useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CullComparisonControls } from "@/components/CullComparisonControls";
import {
  type ComparisonMediaState,
  CullComparisonPane,
  type CullComparisonPhoto,
  cullComparisonIdentity,
} from "@/components/CullComparisonPane";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useCullComparison } from "@/hooks/use-cull-comparison";
import type { ComparisonSide } from "@/utils/cull-comparison-view";
import { getCullThumbnail } from "@/utils/cull-media";

interface Candidate {
  id: number;
  photo: CullComparisonPhoto;
  status: "pending" | "kept" | "rejected";
}

interface FreeComparisonProps {
  items: Map<number, Candidate>;
  onClose: () => void;
  onKeep: (id: number) => Promise<boolean>;
  onRestoreFocus: () => void;
  onReviewChanged?: () => Promise<void>;
  orderedIds: number[];
  sessionId: number;
}

const ACTION =
  "shrink-0 rounded border border-border px-2 py-1 text-xs enabled:hover:bg-muted disabled:opacity-50";

export function CullFreeComparison({
  items,
  onClose,
  onKeep,
  onRestoreFocus,
  onReviewChanged,
  orderedIds,
  sessionId,
}: FreeComparisonProps) {
  const { t } = useTranslation();
  const [leftId, setLeftId] = useState(orderedIds[0]);
  const [rightId, setRightId] = useState(orderedIds[1]);
  const [showThumbnails, setShowThumbnails] = useState(
    () => window.innerHeight >= 560
  );
  const queryClient = useQueryClient();
  const [help, setHelp] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const helpTrigger = useRef<HTMLButtonElement>(null);
  const keepInFlight = useRef(false);
  const [visited, setVisited] = useState<Set<number>>(() => new Set());
  const [roundComplete, setRoundComplete] = useState(false);
  const [noOtherCandidate, setNoOtherCandidate] = useState(false);
  let progressLabel = "cullCompareVisited";
  if (noOtherCandidate) {
    progressLabel = "cullCompareNoOtherCandidate";
  } else if (roundComplete) {
    progressLabel = "cullCompareAllVisited";
  }
  const [attempts, setAttempts] = useState<Record<number, number>>({});
  const [acknowledged, setAcknowledged] = useState<Set<number>>(
    () => new Set()
  );
  const [saving, setSaving] = useState<number | null>(null);
  const [media, setMedia] = useState<Record<string, ComparisonMediaState>>({});
  const left = items.get(leftId);
  const right = items.get(rightId);
  const pair = [left, right] as const;
  const comparison = useCullComparison(
    [
      left && cullComparisonIdentity(left.id, left.photo),
      right && cullComparisonIdentity(right.id, right.photo),
    ],
    true
  );
  const alternatives = orderedIds.filter(
    (id) => id !== leftId && items.has(id)
  );

  function mediaState(item: Candidate) {
    return media[JSON.stringify(cullComparisonIdentity(item.id, item.photo))];
  }
  function canPromote(item?: Candidate) {
    return (
      item && !item.photo.needsContentReview && mediaState(item) === "ready"
    );
  }
  function promote() {
    if (!canPromote(right)) {
      return;
    }
    setLeftId(rightId);
    const index = orderedIds.indexOf(rightId);
    const forward = [
      ...orderedIds.slice(index + 1),
      ...orderedIds.slice(0, index),
    ];
    const available = forward.filter((id) => {
      const item = items.get(id);
      return (
        item &&
        !item.photo.needsContentReview &&
        mediaState(item) !== "unavailable"
      );
    });
    const next = available.find((id) => !visited.has(id));
    setRoundComplete(
      orderedIds.length > 2 &&
        next === undefined &&
        visited.size === orderedIds.length
    );
    setNoOtherCandidate(available.length === 0);
    setRightId(
      next ?? (available.includes(leftId) ? leftId : (available[0] ?? leftId))
    );
  }

  const selectCandidate = useCallback(
    (id: number) => {
      if (id !== leftId) {
        setRoundComplete(false);
        setNoOtherCandidate(false);
        setRightId(id);
      }
    },
    [leftId]
  );

  function step(direction: number) {
    if (alternatives.length === 0) {
      return;
    }
    const index = alternatives.indexOf(rightId);
    const fallback = direction > 0 ? 0 : alternatives.length - 1;
    const next =
      index < 0
        ? fallback
        : (index + direction + alternatives.length) % alternatives.length;
    selectCandidate(alternatives[next]);
  }

  return (
    <>
      <Dialog onOpenChange={(open) => !open && onClose()} open>
        <DialogContent
          className="flex h-[calc(100dvh-1rem)] w-[calc(100dvw-1rem)] max-w-none flex-col gap-2 overflow-y-auto overflow-x-hidden p-3 [@media(max-height:380px)]:gap-1 [@media(max-height:380px)]:p-2"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            onRestoreFocus();
          }}
          onKeyDown={(event) => {
            if (
              help ||
              event.altKey ||
              event.ctrlKey ||
              event.metaKey ||
              (event.target instanceof HTMLElement &&
                event.target.closest("[data-cull-view-controls]")) ||
              event.defaultPrevented
            ) {
              return;
            }
            switch (event.key) {
              case "?":
                if (!event.repeat) {
                  event.preventDefault();
                  setHelp(true);
                }
                break;
              case "ArrowLeft":
              case "ArrowRight":
                event.preventDefault();
                step(event.key === "ArrowLeft" ? -1 : 1);
                break;
              case "0":
                event.preventDefault();
                comparison.reset();
                break;
              case "+":
              case "=":
              case "-":
                event.preventDefault();
                comparison.zoomBy(event.key === "-" ? -1 : 1);
                break;
              default:
                break;
            }
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            dialogRef.current?.focus();
          }}
          ref={dialogRef}
          tabIndex={-1}
        >
          <DialogHeader className="@container">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 pr-6">
              <DialogTitle>{t("cullFreeCompare")}</DialogTitle>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <CullComparisonControls comparison={comparison} />
                <button
                  className={ACTION}
                  onClick={() => setHelp(true)}
                  ref={helpTrigger}
                  type="button"
                >
                  {t("keyboardHelpTitle")}
                </button>
              </div>
            </div>
            <DialogDescription className="sr-only">
              {t("cullFreeCompareDescription")}
            </DialogDescription>
          </DialogHeader>
          <div className="grid min-h-44 min-w-0 flex-1 grid-cols-2 gap-2">
            {/* biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Both panes share the same picture state and control logic. */}
            {pair.map((item, index) => {
              const side: ComparisonSide = index === 0 ? 0 : 1;
              const itemKey =
                item &&
                JSON.stringify(cullComparisonIdentity(item.id, item.photo));
              const available = itemKey && media[itemKey] === "ready";
              const kept =
                item && (item.status === "kept" || acknowledged.has(item.id));
              const label = t(
                side === 0 ? "cullCompareReference" : "cullCompareCandidate"
              );
              return (
                <section
                  className="flex min-h-0 min-w-0 flex-col gap-1"
                  key={side}
                >
                  <div className="flex min-w-0 items-center gap-1.5 text-xs">
                    <span className="shrink-0 font-medium">
                      {side === 1 && right && alternatives.length > 1
                        ? t("cullComparePosition", {
                            index: alternatives.indexOf(rightId) + 1,
                            total: alternatives.length,
                          })
                        : label}
                    </span>
                    {item?.photo.needsContentReview && (
                      <span className="min-w-0 break-words text-amber-500">
                        {t("libraryReliability.cullNeedsReview")}
                      </span>
                    )}
                    {item && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span
                            className="truncate text-muted-foreground"
                            // biome-ignore lint/a11y/noNoninteractiveTabindex: A truncated filename must expose its tooltip to keyboard users.
                            tabIndex={0}
                          >
                            {item.photo.filename}
                          </span>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-[80dvw] break-all">
                          {item.photo.filename}
                        </TooltipContent>
                      </Tooltip>
                    )}
                  </div>
                  <div className="min-h-0 min-w-0 flex-1 overflow-hidden rounded bg-black">
                    {item && itemKey ? (
                      <CullComparisonPane
                        active={comparison.active === side}
                        highlightActive={!comparison.linked}
                        itemId={item.id}
                        key={JSON.stringify([itemKey, attempts[item.id] ?? 0])}
                        onActivate={() => comparison.setActive(side)}
                        onChange={(view, solo) =>
                          comparison.changeView(side, view, solo)
                        }
                        onMediaState={(state) => {
                          setMedia((current) =>
                            current[itemKey] === state
                              ? current
                              : { ...current, [itemKey]: state }
                          );
                          if (
                            state === "ready" &&
                            !item.photo.needsContentReview
                          ) {
                            setVisited((current) =>
                              current.has(item.id)
                                ? current
                                : new Set([...current, item.id])
                            );
                          }
                        }}
                        onScaleChange={(scale) =>
                          comparison.setEffectiveScale(side, scale)
                        }
                        photo={item.photo}
                        sessionId={sessionId}
                        view={comparison.views[side]}
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center p-2 text-center text-sm text-white">
                        {t("cullPhotoUnavailable")}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-1">
                    <button
                      aria-label={`${label} · ${t(kept ? "cullCompareKept" : "cullCompareKeepPhoto")}`}
                      className={ACTION}
                      disabled={
                        !available ||
                        item?.photo.needsContentReview ||
                        kept ||
                        saving !== null
                      }
                      onClick={async () => {
                        if (item && !keepInFlight.current) {
                          keepInFlight.current = true;
                          setSaving(item.id);
                          try {
                            if (await onKeep(item.id)) {
                              setAcknowledged(
                                (current) => new Set([...current, item.id])
                              );
                            }
                          } finally {
                            keepInFlight.current = false;
                            setSaving(null);
                          }
                        }
                      }}
                      type="button"
                    >
                      {item && saving === item.id
                        ? t("cullCompareSaving")
                        : t(kept ? "cullCompareKept" : "cullCompareKeepPhoto")}
                    </button>
                    {item && mediaState(item) === "unavailable" && (
                      <button
                        className={ACTION}
                        onClick={() => {
                          queryClient.invalidateQueries({
                            queryKey: [
                              "cull",
                              "compare-media",
                              sessionId,
                              item.id,
                            ],
                          });
                          queryClient.invalidateQueries({
                            queryKey: [
                              "cull",
                              "compare-preview",
                              item.photo.id,
                            ],
                          });
                          setAttempts((current) => ({
                            ...current,
                            [item.id]: (current[item.id] ?? 0) + 1,
                          }));
                        }}
                        type="button"
                      >
                        {t("retry")}
                      </button>
                    )}
                    {item?.photo.needsContentReview && onReviewChanged && (
                      <button
                        className={ACTION}
                        onClick={onReviewChanged}
                        type="button"
                      >
                        {t("cullCompareReviewChanged")}
                      </button>
                    )}
                    {side === 1 && (
                      <button
                        className={ACTION}
                        disabled={!canPromote(right)}
                        onClick={promote}
                        type="button"
                      >
                        {t("cullCompareUseReference")}
                      </button>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-1">
            <div className="flex flex-wrap items-center gap-1">
              <button
                className={ACTION}
                disabled={alternatives.length <= 1 && Boolean(right)}
                onClick={() => step(-1)}
                type="button"
              >
                {t("previous")}
              </button>
              <button
                className={ACTION}
                disabled={alternatives.length <= 1 && Boolean(right)}
                onClick={() => step(1)}
                type="button"
              >
                {t("next")}
              </button>
            </div>
            <div className="flex items-center gap-1.5 text-xs">
              <Switch
                ariaLabel={t("cullCompareThumbnails")}
                checked={showThumbnails}
                onCheckedChange={setShowThumbnails}
              />
              <span>{t("cullCompareThumbnails")}</span>
            </div>
          </div>
          {(orderedIds.length > 2 || noOtherCandidate) && (
            <p
              aria-live="polite"
              className="shrink-0 text-muted-foreground text-xs"
            >
              {t(progressLabel, {
                count: visited.size,
                total: orderedIds.length,
              })}
            </p>
          )}
          {showThumbnails && (
            <ComparisonThumbnails
              items={items}
              leftId={leftId}
              media={media}
              onSelect={selectCandidate}
              orderedIds={orderedIds}
              rightId={rightId}
              visited={visited}
            />
          )}
        </DialogContent>
      </Dialog>
      <Dialog onOpenChange={setHelp} open={help}>
        <DialogContent
          className="max-h-[calc(100dvh-1rem)] overflow-y-auto"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            helpTrigger.current?.focus();
          }}
          onKeyDown={(event) => {
            if (event.key === "?" && !event.repeat) {
              event.preventDefault();
              setHelp(false);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("keyboardHelpTitle")}</DialogTitle>
            <DialogDescription>
              {t("cullFreeCompareDescription")}
            </DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm">
            <dt>← / →</dt>
            <dd>
              {t("previous")} / {t("next")}
            </dd>
            <dt>+ / −</dt>
            <dd>
              {t("cullZoomIn")} / {t("cullZoomOut")}
            </dd>
            <dt>0</dt>
            <dd>{t("cullCompareFit")}</dd>
            <dt>{t("cullCompareDoubleClick")}</dt>
            <dd>{t("cullCompareActualPixels")}</dd>
            <dt>Esc</dt>
            <dd>{t("close")}</dd>
          </dl>
        </DialogContent>
      </Dialog>
    </>
  );
}

const ComparisonThumbnails = memo(function ComparisonThumbnails({
  items,
  leftId,
  rightId,
  orderedIds,
  media,
  onSelect,
  visited,
}: Pick<FreeComparisonProps, "orderedIds" | "items"> & {
  leftId: number;
  rightId: number;
  media: Record<string, ComparisonMediaState>;
  onSelect: (id: number) => void;
  visited: Set<number>;
}) {
  const { t } = useTranslation();
  const rail = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: orderedIds.length,
    estimateSize: () => 60,
    gap: 4,
    horizontal: true,
    overscan: 3,
    getScrollElement: () => rail.current,
  });
  const activeIndex = orderedIds.indexOf(rightId);
  useEffect(() => {
    if (activeIndex >= 0) {
      virtualizer.scrollToIndex(activeIndex, { align: "auto" });
    }
  }, [activeIndex, virtualizer]);
  return (
    <div
      className="h-12 min-h-0 min-w-0 shrink-0 overflow-x-auto [@media(max-height:380px)]:h-9"
      data-testid="cull-comparison-thumbnails"
      ref={rail}
    >
      <div
        className="relative h-full"
        style={{ width: virtualizer.getTotalSize() }}
      >
        {/* biome-ignore lint/complexity/noExcessiveCognitiveComplexity: The thumbnail carries its visual and accessible state together. */}
        {virtualizer.getVirtualItems().map((entry) => {
          const id = orderedIds[entry.index];
          const item = items.get(id);
          if (!item) {
            return null;
          }
          const failed =
            media[JSON.stringify(cullComparisonIdentity(id, item.photo))] ===
            "unavailable";
          let stateLabel = "";
          let border = "border-transparent";
          if (id === leftId || id === rightId) {
            border = "border-primary";
            stateLabel = t(
              id === leftId ? "cullCompareReference" : "cullCompareCandidate"
            );
          } else if (failed) {
            stateLabel = t("cullPhotoUnavailable");
          } else if (visited.has(id)) {
            border = "border-muted-foreground";
            stateLabel = t("cullCompareSeen");
          }
          const src =
            item.photo.source?.kind === "project" || item.photo.thumbnailPath
              ? getCullThumbnail(item.photo)
              : "";
          return (
            <Tooltip key={id}>
              <TooltipTrigger asChild>
                <button
                  aria-current={id === rightId ? "true" : undefined}
                  aria-label={
                    stateLabel
                      ? `${item.photo.filename} · ${stateLabel}`
                      : item.photo.filename
                  }
                  className={`absolute top-0 h-10 w-[60px] overflow-hidden rounded border-2 bg-black focus-visible:ring-2 focus-visible:ring-primary [@media(max-height:380px)]:h-7 ${border}`}
                  onClick={() => onSelect(id)}
                  style={{ insetInlineStart: entry.start }}
                  type="button"
                >
                  {src && !failed ? (
                    <img
                      alt=""
                      className="h-full w-full object-contain"
                      height={40}
                      src={src}
                      width={60}
                    />
                  ) : (
                    <span className="block truncate px-1 text-white text-xs">
                      {failed ? "—" : item.photo.filename}
                    </span>
                  )}
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-[80dvw] break-all">
                {item.photo.filename}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
    </div>
  );
});
