// biome-ignore-all lint/a11y/noStaticElementInteractions: scoped component lint cleanup preserves existing UI behavior
// biome-ignore-all lint/a11y/noNoninteractiveElementInteractions: scoped component lint cleanup preserves existing UI behavior
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { CheckCircle2, HelpCircle, Swords, Undo2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { cullActions } from "@/actions/cull";
import { CullComparisonControls } from "@/components/CullComparisonControls";
import {
  type ComparisonMediaState,
  CullComparisonPane,
  cullComparisonIdentity,
} from "@/components/CullComparisonPane";
import { CullWaitingState } from "@/components/CullWaitingState";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useChromeVisibility } from "@/hooks/use-chrome-visibility";
import { useCullComparison } from "@/hooks/use-cull-comparison";
import { useDebouncedFlag } from "@/hooks/use-debounced-flag";
import { PK_MODE_CONFIG } from "@/ipc/cull/elo";
import type { SessionSummary } from "@/routes/cull.$sessionId";
import type { CullAvailability } from "@/types/cull";
import type { CullMediaPhoto } from "@/utils/cull-media";
import { cullShortcutBlocked } from "@/utils/cull-shortcuts";

// ── Types ──

interface PhotoInfo extends CullMediaPhoto {
  duelPreviewPath?: string | null;
  fileDate: number | null;
  filename: string;
  fileSize: number;
  format: string;
  height: number;
  id: number;
  isFavorite: boolean | null;
  isIndexed: boolean;
  path: string;
  thumbnailPath: string | null;
  width: number;
}

interface PairItem {
  comparisons: number;
  losses: number;
  photo: PhotoInfo;
  rating: number;
  sessionPhotoId: number;
  wins: number;
}

interface ExifData {
  advanced?: {
    capture?: { captureMode?: string | null };
    processing?: { inCameraLook?: string | null };
  } | null;
  aperture: number | null;
  cameraMake: string | null;
  cameraModel: string | null;
  dateTaken: number | null;
  focalLength: string | null;
  iso: number | null;
  lensModel: string | null;
  shutterSpeed: string | null;
}

interface PairResult {
  availability?: CullAvailability;
  changedLibraryPhotos?: number;
  done: boolean;
  pair?: PairItem[];
  phase?: string;
  preparing?: boolean;
  reason?: string;
  stats: {
    total: number;
    completed: number;
    remaining: number;
    ready?: number;
  };
  unavailableLibraryPhotos?: number;
  waiting?: boolean;
}

interface CullDuelProps {
  onCompleted?: () => void;
  /** Called after every mutation so the parent can invalidate its session query */
  onMutationSuccess: () => void;
  onReview?: () => void;
  onSourceDetails?: () => void;
  onViewResults?: () => void;
  session: Pick<
    SessionSummary,
    "id" | "mode" | "pkMode" | "totalPhotos" | "completedComparisons" | "status"
  >;
}

function useExifHover() {
  const [visible, setVisible] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hide = useCallback(() => {
    clearTimeout(timer.current);
    setVisible(false);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    visible,
    hide,
    enter: () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setVisible(true), 400);
    },
  };
}

const PAIR_REASON = {
  similarity: "cullPairReasonSimilarity",
  fill: "cullPairReasonExploration",
  rating: "cullPairReasonRating",
  recompare: "cullPairReasonRecheck",
} as const;

const FATIGUE_THRESHOLD = 100;
const MAX_FATIGUE_REMINDERS = 2;

function formatExifDate(ts: number | null): string {
  if (!ts) {
    return "";
  }
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ── Component ──

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: duel state and keyboard workflow are intentionally kept together
export function CullDuel({
  session,
  onMutationSuccess,
  onSourceDetails,
  onReview,
  onViewResults,
  onCompleted,
}: CullDuelProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [feedback, setFeedback] = useState<{
    key: string;
    token: number;
  } | null>(null);
  useEffect(() => {
    if (!feedback) {
      return;
    }
    const timer = setTimeout(() => setFeedback(null), 2200);
    return () => clearTimeout(timer);
  }, [feedback]);

  // React 19: mark pair-switch state as non-urgent transition
  const [isTransitioning, startTransition] = useTransition();

  // Increment to trigger a fresh getNextPair IPC call
  const [pairFetchId, setPairFetchId] = useState(0);
  const roundKey = `${session.id}:${pairFetchId}`;
  const lockedRound = useRef<string | null>(null);

  // EXIF hover overlay visibility per side — React state ensures clean transition start
  const leftExif = useExifHover();
  const rightExif = useExifHover();
  const hideLeftExif = leftExif.hide;
  const hideRightExif = rightExif.hide;

  // Accumulates broken-photo IDs across the session; never cleared on
  // successful mutations because a broken photo stays broken. Sent to
  // backend as excludeIds to prevent infinite retry loops.
  const erroredPhotosRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    erroredPhotosRef.current.clear();
  }, []);

  // keepPreviousData holds old pair visible while next pair fetches
  const pairQuery = useQuery({
    queryKey: ["cull", "pair", session.id, pairFetchId],
    queryFn: async () => {
      const excludeSessionPhotoIds = Array.from(erroredPhotosRef.current);
      const result = (await cullActions.getNextPair({
        sessionId: session.id,
        excludeSessionPhotoIds:
          excludeSessionPhotoIds.length > 0
            ? excludeSessionPhotoIds
            : undefined,
      })) as PairResult;
      return result;
    },
    placeholderData: keepPreviousData,
    refetchInterval: (query) => {
      if (query.state.data?.availability) {
        return query.state.data.waiting ? 700 : false;
      }
      return query.state.data?.waiting || query.state.data?.preparing
        ? 700
        : false;
    },
    refetchOnWindowFocus: false,
    // pairFetchId changes force a fresh fetch each time
    staleTime: 0,
    gcTime: 30_000,
  });

  const pairData = pairQuery.data;
  const done = pairData?.done ?? false;
  const pair = pairData?.pair;
  const stats = pairData?.stats ?? null;
  const isSessionCompleted = done || session.status === "completed";

  const identities = [
    pair?.[0] && cullComparisonIdentity(pair[0].sessionPhotoId, pair[0].photo),
    pair?.[1] && cullComparisonIdentity(pair[1].sessionPhotoId, pair[1].photo),
  ] as const;
  const comparison = useCullComparison([...identities]);
  const leftKey = JSON.stringify([session.id, identities[0]]);
  const rightKey = JSON.stringify([session.id, identities[1]]);
  const [visiblePhotos, setVisiblePhotos] = useState<[string, string]>([
    "",
    "",
  ]);
  const pairVisible =
    visiblePhotos[0] === leftKey && visiblePhotos[1] === rightKey;

  const submitMutation = useMutation({
    mutationFn: async (params: {
      winnerId: number;
      loserId: number;
      isDraw?: boolean;
    }) => {
      const leftWins = params.winnerId === pair?.[0]?.sessionPhotoId;
      await cullActions.submitComparison({ sessionId: session.id, ...params });
      if (params.isDraw) {
        return "cullCompareDrawSaved";
      }
      return leftWins ? "cullCompareLeftSaved" : "cullCompareRightSaved";
    },
    onSuccess: (key) => {
      setFeedback({ key, token: Date.now() });
      onMutationSuccess();
      startTransition(() => {
        setPairFetchId((n) => n + 1);
        hideLeftExif();
        hideRightExif();
      });
    },
    onError: (err) => {
      lockedRound.current = null;
      console.error("[submitComparison] failed:", err);
      toast.error(t("cullActionFailed"));
    },
  });

  const skipMutation = useMutation({
    mutationFn: async (params: { photoAId: number; photoBId: number }) => {
      const result = await cullActions.recordSkip({
        sessionId: session.id,
        ...params,
      });
      if (!result.success) {
        throw new Error(result.reason);
      }
    },
    onSuccess: () => {
      setFeedback({ key: "cullCompareSkipped", token: Date.now() });
      onMutationSuccess();
      startTransition(() => {
        setPairFetchId((n) => n + 1);
        hideLeftExif();
        hideRightExif();
      });
    },
    onError: (err) => {
      lockedRound.current = null;
      if (err.message === "CULL_SESSION_COMPLETED") {
        onMutationSuccess();
        onViewResults?.();
        setPairFetchId((value) => value + 1);
      }
      console.error("[recordSkip] failed:", err);
      toast.error(t("cullActionFailed"));
    },
  });

  const undoMutation = useMutation({
    mutationFn: async () => {
      return await cullActions.undoLastAction({
        sessionId: session.id,
      });
    },
    onSuccess: (result) => {
      if (!result.success) {
        lockedRound.current = null;
        toast.info(t("cullNothingToUndo"));
        return;
      }
      setFeedback({ key: "cullCompareUndone", token: Date.now() });
      onMutationSuccess();
      startTransition(() => {
        setPairFetchId((n) => n + 1);
        hideLeftExif();
        hideRightExif();
      });
    },
    onError: (err) => {
      lockedRound.current = null;
      console.error("[undoLastAction] failed:", err);
      toast.error(t("cullActionFailed"));
    },
  });

  const completeMutation = useMutation({
    mutationFn: async (natural: boolean) => {
      return await cullActions.completeSession({
        sessionId: session.id,
        natural,
      });
    },
    onSuccess: () => {
      onMutationSuccess();
      (onCompleted ?? onViewResults)?.();
    },
    onError: (err) => {
      lockedRound.current = null;
      console.error("[completeSession] failed:", err);
      toast.error(t("cullActionFailed"));
    },
  });

  // A session can become exhausted naturally when getNextPair finds no
  // remaining pair. Persist that state so the session list and its progress
  // bar agree with the completed result view.
  const autoCompleteSessionRef = useRef<number | null>(null);
  useEffect(() => {
    if (
      !done ||
      pairQuery.isLoading ||
      session.status === "completed" ||
      autoCompleteSessionRef.current === session.id
    ) {
      return;
    }
    autoCompleteSessionRef.current = session.id;
    completeMutation.mutate(true);
  }, [
    completeMutation.mutate,
    done,
    pairQuery.isLoading,
    session.id,
    session.status,
  ]);

  // Unified "is submitting" gate — disables all action buttons
  const isSubmitting =
    submitMutation.isPending ||
    skipMutation.isPending ||
    undoMutation.isPending ||
    completeMutation.isPending ||
    pairQuery.isFetching ||
    pairQuery.isPlaceholderData ||
    isTransitioning ||
    lockedRound.current === roundKey;

  const acquireRound = useCallback(() => {
    // Keep the synchronous gate through acknowledgement and placeholder data.
    if (isSubmitting || lockedRound.current === roundKey) {
      return false;
    }
    lockedRound.current = roundKey;
    return true;
  }, [isSubmitting, roundKey]);

  const { mutate: submitComparison } = submitMutation;
  const { mutate: skipPair } = skipMutation;
  const { mutate: undoComparison } = undoMutation;

  const decide = useCallback(
    (current: PairItem[], decision: "left" | "right" | "draw" | "skip") => {
      if ((decision !== "skip" && !pairVisible) || !acquireRound()) {
        return;
      }
      const [a, b] = current;
      if (decision === "skip") {
        skipPair({ photoAId: a.sessionPhotoId, photoBId: b.sessionPhotoId });
        return;
      }
      submitComparison({
        winnerId: (decision === "right" ? b : a).sessionPhotoId,
        loserId: (decision === "right" ? a : b).sessionPhotoId,
        ...(decision === "draw" && { isDraw: true }),
      });
    },
    [acquireRound, pairVisible, skipPair, submitComparison]
  );

  const undoDecision = useCallback(() => {
    if (acquireRound()) {
      undoComparison();
    }
  }, [acquireRound, undoComparison]);

  // On image load failure: track the broken ID in erroredPhotosRef,
  // then skip to next pair without submitting a comparison.
  const handleImageError = useCallback(
    (side: "left" | "right") => {
      const current = pairQuery.data?.pair;
      if (!current) {
        return;
      }

      const errored = side === "left" ? current[0] : current[1];
      if (!errored || erroredPhotosRef.current.has(errored.sessionPhotoId)) {
        return;
      }
      erroredPhotosRef.current.add(errored.sessionPhotoId);

      toast.warning(t("cullPhotoUnavailable"), { duration: 2500 });

      // Skip without submitting — server-side progress stays correct
      startTransition(() => {
        setPairFetchId((n) => n + 1);
        hideLeftExif();
        hideRightExif();
      });
    },
    [pairQuery.data?.pair, t, hideLeftExif, hideRightExif]
  );
  const reportLeftMedia = useCallback(
    (state: ComparisonMediaState) => {
      const key = state === "ready" ? leftKey : "";
      setVisiblePhotos((current) =>
        current[0] === key ? current : [key, current[1]]
      );
      if (state === "unavailable") {
        handleImageError("left");
      }
    },
    [handleImageError, leftKey]
  );
  const reportRightMedia = useCallback(
    (state: ComparisonMediaState) => {
      const key = state === "ready" ? rightKey : "";
      setVisiblePhotos((current) =>
        current[1] === key ? current : [current[0], key]
      );
      if (state === "unavailable") {
        handleImageError("right");
      }
    },
    [handleImageError, rightKey]
  );

  // Dialogs, fatigue, EXIF
  const [exifLeft, setExifLeft] = useState<ExifData | null>(null);
  const [exifRight, setExifRight] = useState<ExifData | null>(null);
  const [finishConfirmOpen, setFinishConfirmOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [fatigueOpen, setFatigueOpen] = useState(false);
  const reason = pairData?.reason;
  const reasonKey =
    reason && Object.hasOwn(PAIR_REASON, reason)
      ? PAIR_REASON[reason as keyof typeof PAIR_REASON]
      : undefined;

  const helpButton = useRef<HTMLButtonElement>(null);
  const helpReturnFocus = useRef<HTMLElement | null>(null);
  const openHelp = useCallback(() => {
    helpReturnFocus.current =
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
        ? document.activeElement
        : helpButton.current;
    setShortcutsOpen(true);
  }, []);
  const finishConfirmOpenRef = useRef(false);
  finishConfirmOpenRef.current = finishConfirmOpen;
  const fatigueOpenRef = useRef(false);

  // Chrome auto-hide: toolbars fade out after 2s of mouse inactivity
  const { visible: chromeVisible, ...chromeBindings } = useChromeVisibility({
    forceVisible:
      finishConfirmOpen || fatigueOpen || shortcutsOpen || Boolean(feedback),
  });

  const comparisonCountRef = useRef(0);
  const fatigueRemindersRef = useRef(0);

  useEffect(() => {
    comparisonCountRef.current = 0;
    fatigueRemindersRef.current = 0;
  }, []);

  // Load EXIF when pair changes
  useEffect(() => {
    if (!pair) {
      setExifLeft(null);
      setExifRight(null);
      return;
    }
    const [a, b] = pair;
    let cancelled = false;

    async function load() {
      try {
        const [ea, eb] = await Promise.all([
          cullActions
            .getPhotoExif({
              sessionId: session.id,
              sessionPhotoId: a.sessionPhotoId,
            })
            .catch(() => null),
          cullActions
            .getPhotoExif({
              sessionId: session.id,
              sessionPhotoId: b.sessionPhotoId,
            })
            .catch(() => null),
        ]);
        if (cancelled) {
          return;
        }
        setExifLeft(ea as ExifData | null);
        setExifRight(eb as ExifData | null);

        // Fatigue check
        comparisonCountRef.current++;
        if (
          fatigueRemindersRef.current < MAX_FATIGUE_REMINDERS &&
          comparisonCountRef.current > 0 &&
          comparisonCountRef.current % FATIGUE_THRESHOLD === 0
        ) {
          fatigueRemindersRef.current++;
          setFatigueOpen(true);
        }
      } catch {
        /* EXIF is non-critical */
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [pair, session.id]);

  // Keyboard shortcuts — pair data via ref to avoid stale closures.
  // Mutation functions are stable references from useMutation.
  const pairRef = useRef(pair);
  pairRef.current = pair;

  useEffect(() => {
    fatigueOpenRef.current = fatigueOpen;
  }, [fatigueOpen]);

  useEffect(() => {
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: shortcut handler preserves the existing keyboard workflow
    function onKey(e: KeyboardEvent) {
      if (e.repeat || cullShortcutBlocked(e)) {
        return;
      }
      if (
        !(e.ctrlKey || e.metaKey || e.altKey || isSubmitting) &&
        pairRef.current
      ) {
        if (e.key === "0") {
          e.preventDefault();
          comparison.reset();
          return;
        }
        if (e.key === "+" || e.key === "=" || e.key === "-") {
          e.preventDefault();
          comparison.zoomBy(e.key === "-" ? -1 : 1);
          return;
        }
      }
      if (e.key === "?" && !(e.ctrlKey || e.metaKey || e.altKey)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        openHelp();
        return;
      }
      if (fatigueOpenRef.current || finishConfirmOpenRef.current) {
        return;
      }
      if (isSessionCompleted) {
        return;
      }
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLElement &&
          e.target.closest("[data-cull-view-controls]"))
      ) {
        return;
      }

      const current = pairRef.current;
      if (
        (e.key === " " && e.target instanceof HTMLButtonElement) ||
        e.altKey ||
        e.metaKey ||
        (e.ctrlKey && e.key !== "z")
      ) {
        return;
      }

      if (e.key === "ArrowLeft" && current) {
        e.preventDefault();
        decide(current, "left");
      } else if (e.key === "ArrowRight" && current) {
        e.preventDefault();
        decide(current, "right");
      } else if ((e.key === " " || e.key === "ArrowDown") && current) {
        e.preventDefault();
        decide(current, "skip");
      } else if (e.key === "z" && e.ctrlKey) {
        e.preventDefault();
        undoDecision();
      } else if (e.key === "d" && !e.ctrlKey && !e.metaKey && current) {
        e.preventDefault();
        decide(current, "draw");
      }
    }
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [
    isSessionCompleted,
    isSubmitting,
    decide,
    undoDecision,
    comparison,
    openHelp,
  ]);

  // showTransition 即时拦截交互，showSpinner 经 150ms 防抖避免频闪
  const isFetchingNext = pairQuery.isFetching && !pairQuery.isLoading;
  const showTransition = isTransitioning || isFetchingNext;
  const showSpinner = useDebouncedFlag(showTransition, 150);

  // Done state
  if (isSessionCompleted && !pairQuery.isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-center">
          <Swords className="mx-auto h-12 w-12 text-success/50" />
          <p className="mt-4 font-medium text-[16px] text-foreground">
            {t("cullAllComparisonsComplete")}
          </p>
          {stats && (
            <p className="mt-2 text-[13px] text-muted-foreground/70">
              {t("cullPhotoCount", { count: stats.total })} ·{" "}
              {t("cullPkCount", { count: stats.completed })}
            </p>
          )}
        </div>
      </div>
    );
  }

  // Loading (first fetch only)
  if (pairQuery.isLoading && !pairQuery.data) {
    return (
      <div className="flex h-full items-center justify-center">
        <LoadingSpinner size="xl" />
      </div>
    );
  }

  if (pairQuery.isError && !pairQuery.data) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <p className="text-[13px] text-destructive">{t("cullActionFailed")}</p>
        <button
          className="rounded-[6px] bg-primary px-3 py-1.5 text-[12px] text-primary-foreground"
          onClick={() => pairQuery.refetch()}
          type="button"
        >
          {t("retry")}
        </button>
      </div>
    );
  }

  if (
    !pair &&
    (pairData?.unavailableLibraryPhotos || pairData?.changedLibraryPhotos)
  ) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 overflow-y-auto p-4 text-center">
        {Boolean(pairData.unavailableLibraryPhotos) && (
          <p role="status">
            {t("cullLibraryMediaBlocked", {
              count: pairData.unavailableLibraryPhotos,
            })}
          </p>
        )}
        {Boolean(pairData.changedLibraryPhotos) && (
          <p>{t("libraryReliability.cullNeedsReview")}</p>
        )}
        <div className="flex flex-wrap justify-center gap-2">
          <button
            className="rounded border px-3 py-2"
            onClick={() => {
              erroredPhotosRef.current.clear();
              queryClient.removeQueries({
                queryKey: ["cull", "compare-preview"],
                type: "inactive",
              });
              setPairFetchId((value) => value + 1);
            }}
            type="button"
          >
            {t("retry")}
          </button>
          <button
            className="rounded border px-3 py-2"
            onClick={onViewResults}
            type="button"
          >
            {t("cullResult")}
          </button>
          <button
            className="rounded border px-3 py-2"
            disabled={isSubmitting}
            onClick={() => {
              if (acquireRound()) {
                completeMutation.mutate(false);
              }
            }}
            type="button"
          >
            {t("cullFinishAndViewResults")}
          </button>
        </div>
      </div>
    );
  }

  if (!pair) {
    return (
      <CullWaitingState
        availability={pairData?.availability}
        onRetry={() => {
          erroredPhotosRef.current.clear();
          setPairFetchId((value) => value + 1);
          onMutationSuccess();
        }}
        onReview={onReview}
        onSourceDetails={onSourceDetails}
      />
    );
  }

  const [left, right] = pair;

  function renderExifRow(label: string, value: string | null | undefined) {
    if (!value) {
      return null;
    }
    return (
      <span className="text-[10px] text-white/50">
        {label}: {value}
      </span>
    );
  }

  function renderExifInfo(exif: ExifData | null, photo: PhotoInfo) {
    return (
      <div className="mt-0 flex max-w-[400px] flex-wrap items-center justify-center gap-x-3 gap-y-0.5">
        {exif ? (
          <>
            {renderExifRow(t("cullFileName"), photo.filename)}
            {photo.source?.kind === "project" &&
              photo.previewWidth &&
              photo.previewHeight &&
              renderExifRow(
                t("cullProject.previewSize", {
                  width: photo.previewWidth,
                  height: photo.previewHeight,
                  originalWidth: photo.width,
                  originalHeight: photo.height,
                }),
                " "
              )}
            {renderExifRow(t("cullDateTaken"), formatExifDate(exif.dateTaken))}
            {renderExifRow(
              t("cullDimensions"),
              `${photo.width}×${photo.height}`
            )}
            {renderExifRow(t("cullSize"), formatFileSize(photo.fileSize))}
            {renderExifRow(
              t("focalLength"),
              exif.focalLength ? `${exif.focalLength}mm` : null
            )}
            {renderExifRow(t("shutter"), exif.shutterSpeed)}
            {renderExifRow(
              t("iso"),
              exif.iso == null ? null : String(exif.iso)
            )}
            {renderExifRow(
              t("aperture"),
              exif.aperture == null ? null : `f/${exif.aperture}`
            )}
            {renderExifRow(
              t("metadataCaptureMode"),
              exif.advanced?.capture?.captureMode
            )}
            {renderExifRow(
              t("metadataInCameraLook"),
              exif.advanced?.processing?.inCameraLook
            )}
          </>
        ) : (
          <span className="text-[10px] text-white/30">{t("cullNoExif")}</span>
        )}
      </div>
    );
  }

  return (
    <div
      className="relative flex h-full min-h-0 min-w-0 select-none flex-col overflow-hidden bg-black"
      {...chromeBindings}
    >
      {/* Top bar — glass overlay */}
      <div
        className={`@container flex shrink-0 flex-wrap items-center justify-between gap-2 border-white/[0.06] border-b bg-background/70 px-3 py-1.5 backdrop-blur-xl transition-opacity duration-500 sm:px-6 sm:py-2 ${
          chromeVisible
            ? "opacity-100"
            : "pointer-events-none opacity-0 focus-within:pointer-events-auto focus-within:opacity-100"
        }`}
      >
        <span className="shrink-0 whitespace-nowrap font-medium text-foreground text-xs">
          {t("cullCompareCount", {
            count: stats?.completed ?? session.completedComparisons,
          })}
        </span>
        <span className="min-w-0 flex-1 truncate whitespace-nowrap text-[11px] text-muted-foreground/70">
          {(() => {
            const pkCount = stats?.completed ?? session.completedComparisons;
            const totalPhotos = stats?.total ?? session.totalPhotos;
            if (totalPhotos <= 0) {
              return null;
            }
            const config =
              PK_MODE_CONFIG[session.pkMode ?? "standard"] ??
              PK_MODE_CONFIG.standard;
            const totalWork =
              Math.ceil((totalPhotos * config.minComparisons) / 2) +
              Math.ceil(totalPhotos * config.recompareFactor);
            return t("cullRemainingPks", {
              count: Math.max(0, totalWork - pkCount),
            });
          })()}
        </span>
        <CullComparisonControls comparison={comparison} />
        <span className="shrink-0 whitespace-nowrap rounded-[3px] bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
          {(() => {
            const labels: Record<string, string> = {
              quick: t("cullPkModeQuick"),
              standard: t("cullPkModeStandard"),
              fine: t("cullPkModeFine"),
            };
            return (
              labels[session.pkMode ?? "standard"] ?? t("cullPkModeStandard")
            );
          })()}
        </span>
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                aria-label={t("keyboardHelpTitle")}
                className="flex items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:text-foreground"
                onClick={openHelp}
                ref={helpButton}
                type="button"
              >
                <HelpCircle className="h-3 w-3" />
              </button>
            </TooltipTrigger>
            <TooltipContent>{t("keyboardHelpTitle")}</TooltipContent>
          </Tooltip>
          <button
            className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
            disabled={isSubmitting}
            onClick={() => setFinishConfirmOpen(true)}
            type="button"
          >
            <CheckCircle2 className="h-3 w-3" />
            {t("cullFinish")}
          </button>
          <button
            className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
            data-testid="cull-duel-undo"
            disabled={isSubmitting}
            onClick={undoDecision}
            type="button"
          >
            <Undo2 className="h-3 w-3" />
            {t("cullUndo")} (Ctrl+Z)
          </button>
        </div>
      </div>

      {/* Photo pair */}
      <div
        className={`relative flex min-h-0 min-w-0 flex-1 animate-photo-fade-in overflow-hidden ${
          showTransition ? "pointer-events-none" : ""
        }`}
      >
        {/* Left photo */}
        <div
          className="relative flex min-h-0 min-w-0 basis-1/2 flex-col items-center justify-center overflow-hidden"
          data-photo-id={left.photo.projectPhotoId ?? left.photo.id}
          data-testid="cull-duel-left"
          onMouseEnter={leftExif.enter}
          onMouseLeave={hideLeftExif}
        >
          <div
            className="min-h-0 w-full min-w-0 flex-1 overflow-hidden"
            data-zoom
          >
            <CullComparisonPane
              active={comparison.active === 0}
              highlightActive={!comparison.linked}
              itemId={left.sessionPhotoId}
              key={leftKey}
              onActivate={() => comparison.setActive(0)}
              onChange={(view, solo) => comparison.changeView(0, view, solo)}
              onInteraction={hideLeftExif}
              onMediaState={reportLeftMedia}
              onScaleChange={(scale) => comparison.setEffectiveScale(0, scale)}
              photo={left.photo}
              sessionId={session.id}
              view={comparison.views[0]}
            />
          </div>

          {/* EXIF hover overlay — fades in on hover */}
          <div
            className={`pointer-events-none absolute right-0 bottom-0 left-0 z-10 transition-opacity duration-200 ${
              leftExif.visible && !showTransition ? "opacity-100" : "opacity-0"
            }`}
          >
            <div className="mx-auto max-h-full max-w-[400px] overflow-hidden px-2 pb-12 sm:px-4 sm:pb-14">
              <div className="rounded-[8px] bg-black/75 px-3 py-1.5">
                {renderExifInfo(exifLeft, left.photo)}
                <div className="mt-0.5 flex items-center justify-center gap-3 text-[10px] text-white/50">
                  <span>
                    {t("cullRating")}: {left.rating}
                  </span>
                  <span>
                    {t("cullWins")}: {left.wins}
                  </span>
                  <span>
                    {t("cullLosses")}: {left.losses}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Pick button — dedicated glass button at bottom */}
          <div className="absolute right-0 bottom-2 left-0 z-10 flex justify-center sm:bottom-3">
            <button
              className="max-w-[calc(100%-1rem)] truncate rounded-full border border-white/20 bg-black/40 px-3 py-1.5 text-[12px] text-white/90 backdrop-blur-md transition-all hover:border-white/35 hover:bg-black/60 hover:text-white hover:shadow-[0_0_16px_-4px_rgba(0,0,0,0.3)] active:scale-[0.96] disabled:opacity-30 sm:px-4"
              disabled={isSubmitting || !pairVisible}
              onClick={(e) => {
                e.stopPropagation();
                decide(pair, "left");
              }}
              type="button"
            >
              ← {t("cullPickLeft")}
            </button>
          </div>
        </div>

        {/* VS divider — vertical gradient + glass badge */}
        <div className="pointer-events-none absolute top-0 right-0 bottom-0 left-1/2 z-10 flex -translate-x-1/2 flex-col items-center">
          {/* Top gradient line */}
          <div className="w-px flex-1 bg-gradient-to-b from-transparent via-white/[0.04] to-white/[0.10]" />
          {/* VS badge with halo */}
          <div className="relative flex h-8 w-8 items-center justify-center rounded-full border border-white/[0.10] bg-black/50 shadow-[0_0_20px_-4px_rgba(255,255,255,0.10)] backdrop-blur-xl sm:h-10 sm:w-10">
            <span className="select-none font-semibold text-[11px] text-white/50 tracking-wider">
              VS
            </span>
          </div>
          {/* Bottom gradient line */}
          <div className="w-px flex-1 bg-gradient-to-b from-white/[0.10] via-white/[0.04] to-transparent" />
        </div>

        {/* Right photo */}
        <div
          className="relative flex min-h-0 min-w-0 basis-1/2 flex-col items-center justify-center overflow-hidden"
          data-photo-id={right.photo.projectPhotoId ?? right.photo.id}
          data-testid="cull-duel-right"
          onMouseEnter={rightExif.enter}
          onMouseLeave={hideRightExif}
        >
          <div
            className="min-h-0 w-full min-w-0 flex-1 overflow-hidden"
            data-zoom
          >
            <CullComparisonPane
              active={comparison.active === 1}
              highlightActive={!comparison.linked}
              itemId={right.sessionPhotoId}
              key={rightKey}
              onActivate={() => comparison.setActive(1)}
              onChange={(view, solo) => comparison.changeView(1, view, solo)}
              onInteraction={hideRightExif}
              onMediaState={reportRightMedia}
              onScaleChange={(scale) => comparison.setEffectiveScale(1, scale)}
              photo={right.photo}
              sessionId={session.id}
              view={comparison.views[1]}
            />
          </div>

          {/* EXIF hover overlay — fades in on hover */}
          <div
            className={`pointer-events-none absolute right-0 bottom-0 left-0 z-10 transition-opacity duration-200 ${
              rightExif.visible && !showTransition ? "opacity-100" : "opacity-0"
            }`}
          >
            <div className="mx-auto max-h-full max-w-[400px] overflow-hidden px-2 pb-12 sm:px-4 sm:pb-14">
              <div className="rounded-[8px] bg-black/75 px-3 py-1.5">
                {renderExifInfo(exifRight, right.photo)}
                <div className="mt-0.5 flex items-center justify-center gap-3 text-[10px] text-white/50">
                  <span>
                    {t("cullRating")}: {right.rating}
                  </span>
                  <span>
                    {t("cullWins")}: {right.wins}
                  </span>
                  <span>
                    {t("cullLosses")}: {right.losses}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Pick button — dedicated glass button at bottom */}
          <div className="absolute right-0 bottom-2 left-0 z-10 flex justify-center sm:bottom-3">
            <button
              className="max-w-[calc(100%-1rem)] truncate rounded-full border border-white/20 bg-black/40 px-3 py-1.5 text-[12px] text-white/90 backdrop-blur-md transition-all hover:border-white/35 hover:bg-black/60 hover:text-white hover:shadow-[0_0_16px_-4px_rgba(0,0,0,0.3)] active:scale-[0.96] disabled:opacity-30 sm:px-4"
              disabled={isSubmitting || !pairVisible}
              onClick={(e) => {
                e.stopPropagation();
                decide(pair, "right");
              }}
              type="button"
            >
              {t("cullPickRight")} →
            </button>
          </div>
        </div>
      </div>

      {/* 防抖 Spinner — 仅过渡持续 > 150ms 时挂载 */}
      {showSpinner && (
        <div className="pointer-events-none absolute top-1/2 left-1/2 z-20 -translate-x-1/2 -translate-y-1/2">
          <LoadingSpinner size="md" variant="overlay" />
        </div>
      )}

      {/* Bottom bar — glass overlay */}
      <div
        className={`flex shrink-0 items-center justify-start gap-2 overflow-x-auto border-white/[0.06] border-t bg-background/70 px-3 py-2 backdrop-blur-xl transition-opacity duration-500 sm:justify-center sm:gap-4 sm:px-6 sm:py-3 ${
          chromeVisible
            ? "opacity-100"
            : "pointer-events-none opacity-0 focus-within:pointer-events-auto focus-within:opacity-100"
        }`}
      >
        <button
          className="shrink-0 whitespace-nowrap rounded-[6px] border border-border bg-secondary px-3 py-1.5 text-[12px] text-muted-foreground transition-all hover:border-foreground/20 hover:bg-secondary/80 hover:text-foreground disabled:opacity-40 sm:px-4"
          disabled={isSubmitting}
          onClick={() => decide(pair, "skip")}
          type="button"
        >
          {t("cullSkip")} (Space)
        </button>
        <button
          className="shrink-0 whitespace-nowrap rounded-[6px] border border-border bg-secondary px-3 py-1.5 text-[12px] text-muted-foreground transition-all hover:border-foreground/20 hover:bg-secondary/80 hover:text-foreground disabled:opacity-40 sm:px-4"
          disabled={isSubmitting || !pairVisible}
          onClick={() => decide(pair, "draw")}
          type="button"
        >
          {t("cullDraw")} (D)
        </button>
        <span
          aria-live="polite"
          className="shrink-0 whitespace-nowrap text-foreground text-xs"
        >
          {feedback && <span key={feedback.token}>{t(feedback.key)}</span>}
        </span>
        {reasonKey && (
          <span className="ml-auto min-w-0 truncate whitespace-nowrap text-[10px] text-white/30">
            {t(reasonKey)}
          </span>
        )}
      </div>

      {/* Finish confirm dialog */}
      {finishConfirmOpen && (
        <Dialog onOpenChange={setFinishConfirmOpen} open={finishConfirmOpen}>
          <DialogContent className="max-h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{t("cullFinishConfirmTitle")}</DialogTitle>
              <DialogDescription>
                {(stats?.ready ?? 0) < (stats?.total ?? session.totalPhotos)
                  ? t("cullFinishConfirmIncomplete", {
                      ready: stats?.ready ?? 0,
                      total: stats?.total ?? session.totalPhotos,
                    })
                  : t("cullFinishConfirmComplete")}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <button
                className="rounded-[6px] px-4 py-2 text-[12px] text-muted-foreground transition-colors hover:text-foreground"
                disabled={isSubmitting}
                onClick={() => setFinishConfirmOpen(false)}
                type="button"
              >
                {t("cancel")}
              </button>
              <button
                className="rounded-[6px] bg-primary px-4 py-2 text-[12px] text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                disabled={isSubmitting}
                onClick={() => {
                  if (acquireRound()) {
                    completeMutation.mutate(false);
                  }
                }}
                type="button"
              >
                {t("cullFinishAndViewResults")}
              </button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Keyboard shortcuts */}
      <Dialog onOpenChange={setShortcutsOpen} open={shortcutsOpen}>
        <DialogContent
          aria-describedby={undefined}
          className="max-h-[calc(100dvh-1rem)] w-[calc(100dvw-1rem)] overflow-y-auto"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = helpReturnFocus.current;
            if (target?.isConnected && !target.matches(":disabled")) {
              target.focus();
            } else {
              helpButton.current?.focus();
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "?" && !event.repeat) {
              event.preventDefault();
              setShortcutsOpen(false);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("cullShortcuts")}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[12px]">
            <kbd className="rounded-[4px] border border-border bg-muted px-2 py-0.5 text-[11px] text-foreground">
              ←
            </kbd>
            <span className="text-muted-foreground">{t("cullPickLeft")}</span>
            <kbd className="rounded-[4px] border border-border bg-muted px-2 py-0.5 text-[11px] text-foreground">
              →
            </kbd>
            <span className="text-muted-foreground">{t("cullPickRight")}</span>
            <kbd className="rounded-[4px] border border-border bg-muted px-2 py-0.5 text-[11px] text-foreground">
              Space
            </kbd>
            <span className="text-muted-foreground">{t("cullSkip")}</span>
            <kbd className="rounded-[4px] border border-border bg-muted px-2 py-0.5 text-[11px] text-foreground">
              D
            </kbd>
            <span className="text-muted-foreground">{t("cullDraw")}</span>
            <kbd className="rounded-[4px] border border-border bg-muted px-2 py-0.5 text-[11px] text-foreground">
              Ctrl+Z
            </kbd>
            <span className="text-muted-foreground">{t("cullUndo")}</span>
            <kbd className="rounded-[4px] border border-border bg-muted px-2 py-0.5 text-[11px] text-foreground">
              +
            </kbd>
            <span className="text-muted-foreground">{t("cullZoomIn")}</span>
            <kbd className="rounded-[4px] border border-border bg-muted px-2 py-0.5 text-[11px] text-foreground">
              -
            </kbd>
            <span className="text-muted-foreground">{t("cullZoomOut")}</span>
            <kbd className="rounded-[4px] border border-border bg-muted px-2 py-0.5 text-[11px] text-foreground">
              0
            </kbd>
            <span className="text-muted-foreground">{t("cullZoomFit")}</span>
            <kbd className="rounded-[4px] border border-border bg-muted px-2 py-0.5 text-[11px] text-foreground">
              Scroll
            </kbd>
            <span className="text-muted-foreground">{t("cullZoomScroll")}</span>
            <kbd className="rounded-[4px] border border-border bg-muted px-2 py-0.5 text-[11px] text-foreground">
              DblClick
            </kbd>
            <span className="text-muted-foreground">
              {t("cullCompareActualPixels")}
            </span>
            <kbd className="rounded-[4px] border border-border bg-muted px-2 py-0.5 text-[11px] text-foreground">
              ?
            </kbd>
            <span className="text-muted-foreground">{t("cullShortcuts")}</span>
          </div>
        </DialogContent>
      </Dialog>

      {/* Fatigue reminder */}
      {fatigueOpen && (
        <Dialog onOpenChange={setFatigueOpen} open={fatigueOpen}>
          <DialogContent className="max-h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] max-w-[340px] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Swords className="h-4 w-4 text-primary" />
                {t("cullFatigueTitle")}
              </DialogTitle>
              <DialogDescription>{t("cullFatigueMsg")}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <button
                className="rounded-[6px] bg-primary px-4 py-2 text-[12px] text-primary-foreground transition-colors hover:bg-primary/90"
                onClick={() => setFatigueOpen(false)}
                type="button"
              >
                {t("cullFatigueDismiss")}
              </button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
