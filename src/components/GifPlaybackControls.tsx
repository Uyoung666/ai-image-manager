import { useTranslation } from "react-i18next";
import { Pause } from "@/components/icons/pause";
import { Play } from "@/components/icons/play";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { useGifPlayer } from "@/hooks/use-gif-player";

export function GifPlaybackControls({
  player,
}: {
  player: ReturnType<typeof useGifPlayer>;
}) {
  const { t, i18n } = useTranslation();
  const seconds = new Intl.NumberFormat(i18n.language, {
    maximumFractionDigits: 1,
    minimumFractionDigits: 1,
  });
  const currentSeconds = seconds.format(player.time / 1000);
  const totalSeconds = seconds.format(player.duration / 1000);
  const playLabel = t(player.playing ? "gifPause" : "gifPlay");
  return (
    <div
      className="absolute inset-x-2 bottom-2 z-10 mx-auto flex w-fit max-w-[calc(100%-1rem)] flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-black/80 px-2 py-1 text-white text-xs"
      data-gif-controls
      data-lightbox-controls
    >
      {player.failed ? (
        <span role="status">{t("gifPlaybackUnavailable")}</span>
      ) : (
        <>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                aria-label={playLabel}
                className="grid size-8 shrink-0 place-items-center rounded hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white"
                onClick={player.toggle}
                type="button"
              >
                {player.playing ? (
                  <Pause className="size-4" />
                ) : (
                  <Play className="size-4" />
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent>{playLabel}</TooltipContent>
          </Tooltip>
          {player.ready && (
            <>
              <input
                aria-label={t("gifProgress")}
                aria-valuetext={currentSeconds}
                className="w-28 min-w-0 flex-[1_1_7rem] cursor-pointer accent-primary sm:w-44"
                max={player.duration}
                min={0}
                onChange={(event) =>
                  player.seek(event.currentTarget.valueAsNumber)
                }
                step={10}
                type="range"
                value={Math.round(player.time / 10) * 10}
              />
              <span className="grid whitespace-nowrap text-right tabular-nums">
                {/* Size the label for the longest elapsed time. */}
                <span
                  aria-hidden="true"
                  className="invisible col-start-1 row-start-1"
                >
                  {totalSeconds} / {totalSeconds} s
                </span>
                <span className="col-start-1 row-start-1">
                  {currentSeconds} / {totalSeconds} s
                </span>
              </span>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex">
                    <Switch
                      ariaLabel={t("gifLoopSetting")}
                      checked={player.loop}
                      onCheckedChange={player.setLoop}
                    />
                  </span>
                </TooltipTrigger>
                <TooltipContent>{t("gifLoopSetting")}</TooltipContent>
              </Tooltip>
            </>
          )}
        </>
      )}
    </div>
  );
}
