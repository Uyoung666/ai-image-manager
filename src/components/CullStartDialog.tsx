import { useQuery } from "@tanstack/react-query";
import { Eye, Swords } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { cullActions } from "@/actions/cull";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SmoothInput } from "@/components/ui/smooth-input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cullSourceStatusKey } from "@/utils/cull-photo-format";

interface CullStartDialogProps {
  defaultName?: string;
  onClose: () => void;
  onCreated: (sessionId: number) => void;
  open: boolean;
  photoIds: number[];
}

const PK_MODE_LABELS = {
  quick: "cullPkModeQuick",
  standard: "cullPkModeStandard",
  fine: "cullPkModeFine",
} as const;

function getPkWorkConfig(pkMode: "quick" | "standard" | "fine") {
  if (pkMode === "quick") {
    return { minComparisons: 5, recompareFactor: 0 };
  }
  if (pkMode === "fine") {
    return { minComparisons: 12, recompareFactor: 0.3 };
  }
  return { minComparisons: 8, recompareFactor: 0.15 };
}

export function CullStartDialog({
  defaultName = "",
  onClose,
  onCreated,
  open,
  photoIds,
}: CullStartDialogProps) {
  const { t } = useTranslation();
  const [name, setName] = useState(defaultName);
  const [preferredMode, setMode] = useState<"duel" | "curate">("duel");

  const [pkMode, setPkMode] = useState<"quick" | "standard" | "fine">(
    "standard"
  );
  const [sortStrategy, setSortStrategy] = useState<"time" | "similarity">(
    "time"
  );
  const [creating, setCreating] = useState(false);
  const countQuery = useQuery({
    enabled: open,
    queryKey: ["cull", "eligible-count", photoIds],
    queryFn: () => cullActions.countCullSourcePhotos({ photoIds }),
  });
  const count = countQuery.data;
  const mode = count === 1 ? "curate" : preferredMode;
  const canStart = count !== undefined && count >= (mode === "curate" ? 1 : 2);

  useEffect(() => {
    if (open) {
      setName(defaultName);
    }
  }, [defaultName, open]);

  const estimatedActions = useMemo(() => {
    if (mode === "curate") {
      return count ?? 0;
    }
    const { minComparisons, recompareFactor } = getPkWorkConfig(pkMode);
    return (
      Math.ceil(((count ?? 0) * minComparisons) / 2) +
      Math.ceil((count ?? 0) * recompareFactor)
    );
  }, [mode, count, pkMode]);

  async function createSession() {
    if (creating || !canStart) {
      return;
    }
    setCreating(true);
    try {
      const session = (await cullActions.createSession({
        mode,
        name: name.trim() || `${t("cullTitle")} · ${count}`,
        photoIds,
        pkMode,
        sortStrategy,
      })) as { id: number };
      onCreated(session.id);
    } catch (error) {
      console.error("[CullStartDialog] create failed:", error);
      const message = error instanceof Error ? error.message : "";
      toast.error(
        t(
          message === "cullNoEligiblePhotos" ||
            message === "cullProject.pkNeedTwo"
            ? message
            : "cullCreateSessionFailed"
        )
      );
    } finally {
      setCreating(false);
    }
  }

  return (
    <Dialog onOpenChange={(value) => !value && onClose()} open={open}>
      <DialogContent className="max-h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] max-w-[460px] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("cullNew")}</DialogTitle>
          <DialogDescription>
            {t(cullSourceStatusKey(count, countQuery.isError), { count })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <SmoothInput
            className="w-full rounded-[6px] border border-input bg-transparent px-3 py-2 text-[13px] outline-none focus:border-primary"
            onChange={(event) => setName(event.target.value)}
            placeholder={t("cullSessionNamePlaceholder")}
            value={name}
          />
          <div className="grid grid-cols-2 gap-2 max-[420px]:grid-cols-1">
            {(["duel", "curate"] as const).map((value) => {
              const disabled = value === "duel" && (count ?? 0) < 2;
              const button = (
                <button
                  className={`flex min-w-0 items-center justify-center gap-2 rounded-[6px] border px-3 py-2 text-center text-[12px] disabled:opacity-50 ${
                    mode === value
                      ? "border-primary/40 bg-primary/10 text-primary"
                      : "border-border text-muted-foreground"
                  }`}
                  disabled={disabled}
                  key={value}
                  onClick={() => setMode(value)}
                  type="button"
                >
                  {value === "duel" ? (
                    <Swords className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                  {t(value === "duel" ? "cullModeDuel" : "cullModeCurate")}
                </button>
              );
              return disabled ? (
                <Tooltip key={value}>
                  <TooltipTrigger asChild>
                    <span
                      className="grid min-w-0"
                      // biome-ignore lint/a11y/noNoninteractiveTabindex: The disabled PK button cannot receive focus to explain the minimum selection.
                      tabIndex={0}
                    >
                      {button}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>{t("cullProject.pkNeedTwo")}</TooltipContent>
                </Tooltip>
              ) : (
                button
              );
            })}
          </div>
          {mode === "duel" ? (
            <div className="grid grid-cols-3 gap-2 max-[420px]:grid-cols-1">
              {(["quick", "standard", "fine"] as const).map((value) => (
                <button
                  className={`min-w-0 break-words rounded-[6px] px-2 py-2 text-[11px] ${
                    pkMode === value
                      ? "bg-primary/10 text-primary"
                      : "bg-muted text-muted-foreground"
                  }`}
                  key={value}
                  onClick={() => setPkMode(value)}
                  type="button"
                >
                  {t(PK_MODE_LABELS[value])}
                </button>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 max-[420px]:grid-cols-1">
              {(["time", "similarity"] as const).map((value) => (
                <button
                  className={`min-w-0 break-words rounded-[6px] px-3 py-2 text-[11px] ${
                    sortStrategy === value
                      ? "bg-primary/10 text-primary"
                      : "bg-muted text-muted-foreground"
                  }`}
                  key={value}
                  onClick={() => setSortStrategy(value)}
                  type="button"
                >
                  {t(
                    value === "time" ? "cullSortByTime" : "cullSortBySimilarity"
                  )}
                </button>
              ))}
            </div>
          )}
          {count !== undefined && count > 0 && (
            <p className="text-[11px] text-muted-foreground">
              {canStart
                ? t("cullEstimatedActions", { count: estimatedActions })
                : t("cullProject.pkNeedTwo")}
            </p>
          )}
        </div>
        <DialogFooter>
          <button
            className="rounded-[6px] px-4 py-2 text-[12px] text-muted-foreground"
            onClick={onClose}
            type="button"
          >
            {t("cancel")}
          </button>
          <button
            className="rounded-[6px] bg-primary px-4 py-2 text-[12px] text-primary-foreground disabled:opacity-50"
            disabled={creating || !canStart}
            onClick={createSession}
            type="button"
          >
            {creating ? t("loading") : t("cullStart")}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
