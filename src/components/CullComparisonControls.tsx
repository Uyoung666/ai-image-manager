import { SlidersHorizontal } from "lucide-react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { useCullComparison } from "@/hooks/use-cull-comparison";

export function CullComparisonControls({
  comparison,
}: {
  comparison: ReturnType<typeof useCullComparison>;
}) {
  const { t } = useTranslation();
  const portal = useRef<HTMLDivElement>(null);
  const switches = (
    <>
      <div className="flex items-center gap-1.5">
        <Switch
          ariaLabel={t("cullCompareLink")}
          checked={comparison.linked}
          disabled={!comparison.compatible}
          onCheckedChange={comparison.setLink}
        />
        <span>{t("cullCompareLink")}</span>
      </div>
      <div className="flex items-center gap-1.5">
        <Switch
          ariaLabel={t("cullCompareKeepView")}
          checked={comparison.keep === "on"}
          disabled={!comparison.compatible}
          onCheckedChange={comparison.setKeep}
        />
        <span>{t("cullCompareKeepView")}</span>
      </div>
    </>
  );
  const status =
    comparison.keep === "paused"
      ? t("cullCompareKeepPaused")
      : !comparison.compatible && t("cullCompareIndependent");
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-2 text-xs"
      data-cull-view-controls
      ref={portal}
    >
      <div className="@min-[900px]:flex hidden flex-wrap items-center gap-2">
        {switches}
      </div>
      <Popover>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <button
                aria-label={t("cullCompareViewSettings")}
                className="@min-[900px]:hidden shrink-0 rounded border p-1.5"
                type="button"
              >
                <SlidersHorizontal aria-hidden="true" className="size-4" />
              </button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent>{t("cullCompareViewSettings")}</TooltipContent>
        </Tooltip>
        <PopoverContent
          align="start"
          className="max-h-(--radix-popover-content-available-height) w-max max-w-[calc(100dvw-1rem)] overflow-y-auto"
          portalContainer={portal.current}
        >
          {switches}
          {status && <p className="max-w-56 text-muted-foreground">{status}</p>}
        </PopoverContent>
      </Popover>
      {status && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              className="rounded px-1 py-1 text-muted-foreground"
              type="button"
            >
              {t(
                comparison.keep === "paused"
                  ? "cullComparePausedShort"
                  : "cullCompareIndependentShort"
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent className="max-w-64">{status}</TooltipContent>
        </Tooltip>
      )}
      <button
        className="shrink-0 rounded border px-2 py-1"
        onClick={comparison.reset}
        type="button"
      >
        {t("cullCompareFit")}
      </button>
    </div>
  );
}
