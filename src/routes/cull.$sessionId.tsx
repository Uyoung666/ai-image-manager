import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, BarChart3, Eye, RotateCcw, Swords } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { cullActions } from "@/actions/cull";
import { enterTemporaryDarkTheme } from "@/actions/theme";
import { CullArchiveButton } from "@/components/CullArchiveButton";
import { CullCurate } from "@/components/CullCurate";
import { CullDuel } from "@/components/CullDuel";
import { CullResult } from "@/components/CullResult";
import { RouteError } from "@/components/RouteError";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useCullArchiveRefresh } from "@/hooks/use-cull-task-archive";
import { cullReturnOptions } from "@/utils/cull-navigation";

// ── Shared types ──

/** Lightweight delta sent by child components after mutation success.
 *  The parent invalidates its session query in response — no manual
 *  state patching needed because TanStack Query refetches atomically. */
export interface CullDelta {
  type: "mutation" | "finish";
}

interface SessionPhoto {
  comparisons: number;
  id: number;
  losses: number;
  photo: {
    id: number;
    filename: string;
    path: string;
    width: number;
    height: number;
    fileSize: number;
    format: string;
    thumbnailPath: string | null;
    fileDate: number | null;
    isFavorite: boolean | null;
    isIndexed: boolean;
  };
  rank?: number | null;
  rating: number;
  status: "pending" | "kept" | "rejected";
  wins: number;
}

export interface Session {
  archivedAt?: number | null;
  canUndoDuelDecision?: boolean;
  completedAt: number | null;
  completedComparisons: number;
  createdAt: number;
  id: number;
  items: SessionPhoto[];
  mode: "duel" | "curate";
  name: string;
  pkMode?: string;
  projectId?: string | null;
  projectScopeOpen?: boolean;
  rankingSessionId?: number | null;
  sortStrategy?: string;
  status: "active" | "completed";
  totalPhotos: number;
}

export interface SessionSummary extends Omit<Session, "items"> {
  keptCount: number;
  pendingCount: number;
  rejectedCount: number;
}

function SessionProgress({
  isDuel,
  keepCount,
  pendingCount,
  rejectCount,
  session,
}: {
  isDuel: boolean;
  keepCount: number;
  pendingCount: number;
  rejectCount: number;
  session: SessionSummary;
}) {
  const { t } = useTranslation();

  if (!isDuel) {
    return t("cullReviewedProgress", {
      done: keepCount + rejectCount,
      total: session.totalPhotos,
    });
  }
  if (session.status === "completed") {
    return `${t("cullPkCount", { count: session.completedComparisons })} · ✓`;
  }
  if (pendingCount === 0) {
    return t("cullPkCount", { count: session.completedComparisons });
  }

  let matchesPerPhoto = 8;
  let retryFactor = 0.15;
  if (session.pkMode === "quick") {
    matchesPerPhoto = 5;
    retryFactor = 0;
  } else if (session.pkMode === "fine") {
    matchesPerPhoto = 12;
    retryFactor = 0.3;
  }
  const retryBonus = Math.ceil(pendingCount * retryFactor);
  const total = Math.max(
    1,
    Math.ceil((pendingCount * matchesPerPhoto) / 2) + retryBonus
  );
  return t("cullPkProgress", {
    done: session.completedComparisons,
    total,
  });
}

function CullSessionContent({
  isDuel,
  onMutationSuccess,
  onRetry,
  onUpdate,
  onViewResults,
  onDuelResumed,
  resultData,
  resultIsError,
  session,
  showResults,
}: {
  isDuel: boolean;
  onMutationSuccess: () => void;
  onRetry: () => void;
  onUpdate: () => void;
  onViewResults: () => void;
  onDuelResumed: () => void;
  resultData: Session | null;
  resultIsError: boolean;
  session: SessionSummary;
  showResults: boolean;
}) {
  const { t } = useTranslation();

  if (!showResults) {
    return isDuel ? (
      <CullDuel
        onMutationSuccess={onMutationSuccess}
        onViewResults={onViewResults}
        session={session}
      />
    ) : (
      <CullCurate onMutationSuccess={onMutationSuccess} session={session} />
    );
  }
  if (resultData) {
    return (
      <CullResult
        onDuelResumed={onDuelResumed}
        onUpdate={onUpdate}
        session={resultData}
      />
    );
  }
  if (resultIsError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <p className="text-[13px] text-destructive">{t("cullActionFailed")}</p>
        <button
          className="rounded-[6px] bg-primary px-3 py-1.5 text-[12px] text-primary-foreground"
          onClick={onRetry}
          type="button"
        >
          {t("retry")}
        </button>
      </div>
    );
  }
  return (
    <div className="flex h-full items-center justify-center">
      <LoadingSpinner size="xl" />
    </div>
  );
}

export function CullSessionPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { sessionId } = Route.useParams();
  const queryClient = useQueryClient();
  const [showResults, setShowResults] = useState(false);

  // Lightweight summary stays on the hot path; full result rows load only
  // when the user opens the result view.
  const sessionQuery = useQuery({
    queryKey: ["cull", "summary", sessionId],
    queryFn: async () => {
      const result = await cullActions.getSessionSummary({
        sessionId: Number(sessionId),
      });
      return result as SessionSummary;
    },
    staleTime: 10_000,
  });

  useCullArchiveRefresh("library", Number(sessionId), sessionQuery.refetch);

  const resultQuery = useQuery({
    queryKey: ["cull", "session", sessionId],
    queryFn: async () => {
      const result = await cullActions.getSession({
        sessionId: Number(sessionId),
      });
      return result as Session;
    },
    enabled:
      showResults &&
      Boolean(sessionQuery.data) &&
      !sessionQuery.data?.projectId,
    staleTime: 5000,
  });

  const session = sessionQuery.data ?? null;
  const isLoading = sessionQuery.isLoading && !sessionQuery.data;

  useEffect(() => {
    if (session?.projectId) {
      navigate({
        to: "/shooting-projects/$projectId",
        params: { projectId: session.projectId },
        replace: true,
      });
    }
  }, [session?.projectId, navigate]);

  useEffect(() => {
    if (session?.projectId || session?.mode !== "duel") {
      return;
    }
    return enterTemporaryDarkTheme();
  }, [session?.mode, session?.projectId]);

  useEffect(() => {
    if (!session?.projectId && session?.status === "completed") {
      setShowResults(true);
    }
  }, [session?.status, session?.projectId]);

  // File-change listener: invalidates both session AND pair queries
  // so header stats refresh AND CullDuel/CullCurate immediately refetch.
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (event.data?.channel !== "file-change") {
        return;
      }
      const { type, photoId } = event.data as {
        type: string;
        photoId?: number;
      };
      if (
        !photoId &&
        type !== "update" &&
        type !== "status" &&
        type !== "remove"
      ) {
        return;
      }

      queryClient.invalidateQueries({
        queryKey: ["cull", "summary", sessionId],
      });
      queryClient.invalidateQueries({
        queryKey: ["cull", "session", sessionId],
      });
      // Also invalidate the active pair query so CullDuel/CullCurate
      // immediately refetch instead of waiting on stale pair data.
      // Without this, the child component sits frozen with the old
      // pair because its query key hasn't changed.
      queryClient.invalidateQueries({
        queryKey: ["cull", "pair", Number(sessionId)],
      });

      if (type === "remove") {
        toast.warning(t("cullPhotoDeletedExternally"));
      }
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [sessionId, queryClient, t]);

  // Called by child components after every mutation
  const onMutationSuccess = useCallback(() => {
    queryClient.invalidateQueries({
      queryKey: ["cull", "summary", sessionId],
    });
  }, [sessionId, queryClient]);

  // Loading state
  if (isLoading || session?.projectId) {
    return (
      <div
        className="flex h-full items-center justify-center bg-black"
        data-immersive-kind="cull"
        data-surface="immersive"
      >
        <LoadingSpinner size="xl" />
      </div>
    );
  }

  if (sessionQuery.isError) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-3 bg-black"
        data-immersive-kind="cull"
        data-surface="immersive"
      >
        <p className="text-[13px] text-destructive">{t("cullActionFailed")}</p>
        <button
          className="rounded-[6px] bg-primary px-3 py-1.5 text-[12px] text-primary-foreground"
          onClick={() => sessionQuery.refetch()}
          type="button"
        >
          {t("retry")}
        </button>
      </div>
    );
  }

  // Not-found
  if (!session) {
    return (
      <div
        className="flex h-full items-center justify-center bg-black"
        data-immersive-kind="cull"
        data-surface="immersive"
      >
        <p className="text-muted-foreground">{t("cullSessionNotFound")}</p>
      </div>
    );
  }

  // ── Derived data ──
  const isDuel = session.mode !== "curate";
  const keepCount = session.keptCount;
  const rejectCount = session.rejectedCount;
  const pendingCount = session.pendingCount;

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-black"
      data-immersive-kind="cull"
      data-surface="immersive"
    >
      {/* Header */}
      <TooltipProvider>
        <div
          className="flex shrink-0 items-center justify-between border-border border-b px-3 py-2 sm:px-6 sm:py-3"
          data-surface="immersive-chrome"
        >
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 sm:gap-x-4">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  aria-label={t("cullProject.back")}
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                  onClick={() =>
                    navigate(cullReturnOptions("library", sessionId))
                  }
                  type="button"
                >
                  <ArrowLeft className="h-5 w-5" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{t("cullProject.back")}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <h1
                  className="min-w-0 max-w-full truncate font-semibold text-[16px] text-foreground"
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: truncated task name must expose its tooltip to keyboard users
                  tabIndex={0}
                >
                  {session.name}
                </h1>
              </TooltipTrigger>
              <TooltipContent>{session.name}</TooltipContent>
            </Tooltip>
            {!(showResults || isDuel) && (
              <span className="min-w-0 truncate text-[12px] text-muted-foreground/70">
                <SessionProgress
                  isDuel={isDuel}
                  keepCount={keepCount}
                  pendingCount={pendingCount}
                  rejectCount={rejectCount}
                  session={session}
                />
              </span>
            )}
            {(showResults || !isDuel) && (
              <>
                <span className="shrink-0 rounded-[4px] bg-success/10 px-1.5 py-0.5 font-medium text-[10px] text-success">
                  {t("cullKeptCount", { count: keepCount })}
                </span>
                <span className="shrink-0 rounded-[4px] bg-destructive/10 px-1.5 py-0.5 font-medium text-[10px] text-destructive">
                  {t("cullRejectedCount", { count: rejectCount })}
                </span>
              </>
            )}
          </div>
          {session.archivedAt != null && (
            <span className="shrink-0 px-2 text-muted-foreground text-xs">
              {t("cullProject.archive.taskArchived")}
            </span>
          )}
          <CullArchiveButton
            onChanged={() => {
              if (session.archivedAt == null) {
                navigate({ to: "/cull" });
              }
            }}
            task={{
              kind: "library",
              id: session.id,
              name: session.name,
              archivedAt: session.archivedAt,
            }}
          />
        </div>
      </TooltipProvider>

      {/* Toggle bar */}
      <div
        className="flex shrink-0 items-center gap-1 overflow-x-auto border-border border-b px-3 py-1.5 sm:px-6 sm:py-2"
        data-surface="immersive-chrome"
      >
        {isDuel ? (
          <button
            className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[6px] px-3 py-1.5 text-[12px] transition-colors ${
              showResults
                ? "text-muted-foreground hover:text-foreground"
                : "bg-primary/10 font-medium text-primary"
            }`}
            onClick={() => setShowResults(false)}
            type="button"
          >
            <Swords className="h-3.5 w-3.5" />
            {t("cullModeDuel")}
          </button>
        ) : (
          <button
            className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[6px] px-3 py-1.5 text-[12px] transition-colors ${
              showResults
                ? "text-muted-foreground hover:text-foreground"
                : "bg-primary/10 font-medium text-primary"
            }`}
            onClick={() => setShowResults(false)}
            type="button"
          >
            <Eye className="h-3.5 w-3.5" />
            {t("cullModeCurate")}
          </button>
        )}
        <button
          className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[6px] px-3 py-1.5 text-[12px] transition-colors ${
            showResults
              ? "bg-primary/10 font-medium text-primary"
              : "text-muted-foreground hover:text-foreground"
          }`}
          onClick={() => {
            setShowResults(true);
            // Invalidate to ensure Result view has fresh data
            queryClient.invalidateQueries({
              queryKey: ["cull", "session", sessionId],
            });
          }}
          type="button"
        >
          <BarChart3 className="h-3.5 w-3.5" />
          {t("cullResult")}
        </button>
        {session.status === "completed" && (
          <button
            className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[6px] px-3 py-1.5 text-[12px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={async () => {
              try {
                await cullActions.resumeSession({ sessionId: session.id });
                await queryClient.invalidateQueries({
                  queryKey: ["cull", "summary", sessionId],
                });
                setShowResults(false);
                toast.success(t("cullSessionResumed"));
              } catch (error) {
                console.error("[resumeSession] failed:", error);
                toast.error(t("cullActionFailed"));
              }
            }}
            type="button"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t("cullResumeSession")}
          </button>
        )}
      </div>

      {/* Content */}
      <div
        className="min-h-0 min-w-0 flex-1 overflow-hidden"
        data-surface="immersive-content"
      >
        <CullSessionContent
          isDuel={isDuel}
          onDuelResumed={async () => {
            await Promise.all([
              sessionQuery.refetch(),
              queryClient.resetQueries({
                queryKey: ["cull", "pair", Number(sessionId)],
              }),
            ]);
            setShowResults(false);
          }}
          onMutationSuccess={onMutationSuccess}
          onRetry={() => resultQuery.refetch()}
          onUpdate={() => {
            queryClient.invalidateQueries({
              queryKey: ["cull", "summary", sessionId],
            });
            queryClient.invalidateQueries({
              queryKey: ["cull", "session", sessionId],
            });
          }}
          onViewResults={() => setShowResults(true)}
          resultData={resultQuery.data ?? null}
          resultIsError={resultQuery.isError}
          session={session}
          showResults={showResults}
        />
      </div>
    </div>
  );
}

export const Route = createFileRoute("/cull/$sessionId")({
  component: CullSessionPage,
  errorComponent: RouteError,
  remountDeps: ({ params }) => params.sessionId,
});
