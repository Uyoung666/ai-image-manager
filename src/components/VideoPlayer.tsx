import { ChevronDown, Copy, FolderOpen, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { openInExplorer, openLibraryVideo } from "@/actions/shell";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { formatVideoDuration, type VideoMetadata } from "@/types/media";
import { toVideoCoverUrl, toVideoStreamUrl } from "@/utils/local-media-url";

interface VideoPhoto extends VideoMetadata {
  fileDate?: number | null;
  filename: string;
  fileSize: number;
  format?: string | null;
  height: number;
  id: number;
  path: string;
  thumbnailPath?: string | null;
  width: number;
}

function OpenVideoButton({ id }: { id: number }) {
  const { t } = useTranslation();
  return (
    <Button
      className="h-auto max-w-full whitespace-normal text-foreground text-xs"
      onClick={() => {
        openLibraryVideo(id)
          .then(({ ok }) => {
            if (!ok) {
              toast.error(t("video.openFailed"));
            }
          })
          .catch(() => toast.error(t("video.openFailed")));
      }}
      variant="outline"
    >
      <Play className="size-3.5" />
      {t("video.openExternal")}
    </Button>
  );
}

export function VideoPlayer({
  photo,
  className = "max-h-full w-full max-w-full",
}: {
  photo: Pick<VideoPhoto, "id" | "filename" | "thumbnailPath">;
  className?: string;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const url = toVideoStreamUrl(photo.id);
  useEffect(() => {
    const video = failed ? null : ref.current;
    if (!(video && url)) {
      return;
    }
    video.src = url;
    video.play().catch(() => undefined);
    return () => {
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [failed, url]);
  if (failed || !url) {
    return (
      <div
        className="grid max-w-full place-items-center gap-3 p-3 text-center [grid-area:1/1]"
        role="status"
      >
        <p className="text-sm text-white">{t("video.playbackFailed")}</p>
        <OpenVideoButton id={photo.id} />
      </div>
    );
  }
  return (
    // biome-ignore lint/a11y/useMediaCaption: Playback of user-supplied local media uses its own available tracks.
    <video
      aria-label={photo.filename}
      className={`bg-black object-contain [grid-area:1/1] ${className}`}
      controls
      onError={() => setFailed(true)}
      playsInline
      poster={toVideoCoverUrl(photo.id, photo.thumbnailPath) || undefined}
      ref={ref}
    />
  );
}

const CODECS = new Map([
  ["hvc1", "HEVC"],
  ["hev1", "HEVC"],
  ["avc1", "H.264"],
  ["avc3", "H.264"],
  ["vp09", "VP9"],
  ["av01", "AV1"],
]);
function videoCodecLabel(code?: string | null) {
  if (!code) {
    return null;
  }
  const name = CODECS.get(code.toLowerCase());
  return name ? `${name} (${code})` : code;
}

function formatSize(bytes: number, number: Intl.NumberFormat) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index++;
  }
  return `${number.format(value)} ${units[index]}`;
}

function VideoCover({ photo }: { photo: VideoPhoto }) {
  const [failed, setFailed] = useState(false);
  const url = toVideoCoverUrl(photo.id, photo.thumbnailPath);
  if (!url || failed) {
    return null;
  }
  return (
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: Hide a missing cached cover when loading fails.
    <img
      alt={photo.filename}
      className="h-auto max-h-[min(200px,30dvh)] w-full rounded-md bg-black/20 object-contain"
      height={photo.height || undefined}
      onError={() => setFailed(true)}
      src={url}
      width={photo.width || undefined}
    />
  );
}

function Summary({
  photo,
  number,
}: {
  photo: VideoPhoto;
  number: Intl.NumberFormat;
}) {
  const primary = [
    photo.durationMs != null &&
      photo.durationMs > 0 &&
      formatVideoDuration(photo.durationMs),
    photo.width > 0 && photo.height > 0 && `${photo.width} × ${photo.height}`,
    photo.frameRate &&
      photo.frameRate > 0 &&
      `${number.format(photo.frameRate)} fps`,
  ]
    .filter(Boolean)
    .join(" · ");
  const secondary = [
    photo.format?.toUpperCase(),
    photo.fileSize != null && formatSize(photo.fileSize, number),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="space-y-1 tabular-nums">
      {primary && <p className="font-semibold text-sm">{primary}</p>}
      <p className="text-xs opacity-70">{secondary}</p>
    </div>
  );
}

const LAST_PATH_SEGMENT = /[^/\\]+$/;
export function VideoDetails({
  photo,
  showCover = false,
}: {
  photo: VideoPhoto;
  showCover?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const number = new Intl.NumberFormat(i18n.language, {
    maximumFractionDigits: 2,
  });
  const folder = photo.path.replace(LAST_PATH_SEGMENT, "");
  const rows = [
    [t("video.videoCodec"), videoCodecLabel(photo.videoCodec)],
    [t("video.audioCodec"), photo.audioCodec],
    [
      t("video.bitrate"),
      photo.videoBitrate
        ? `${number.format(photo.videoBitrate / 1000)} kb/s`
        : null,
    ],
  ];
  return (
    <div
      className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 text-xs [overflow-wrap:anywhere]"
      data-video-details=""
    >
      {showCover && (
        <>
          <VideoCover key={photo.thumbnailPath} photo={photo} />
          <Tooltip>
            <TooltipTrigger asChild>
              {/* biome-ignore lint/a11y/noNoninteractiveTabindex: Expose the full filename to keyboard users. */}
              <p className="truncate font-medium text-sm" tabIndex={0}>
                {photo.filename}
              </p>
            </TooltipTrigger>
            <TooltipContent className="max-w-[min(28rem,calc(100dvw-1rem))] break-all">
              {photo.filename}
            </TooltipContent>
          </Tooltip>
        </>
      )}
      <Summary number={number} photo={photo} />
      <div className="space-y-3 border-current/15 border-t pt-4">
        {photo.fileDate != null && (
          <div className="flex flex-wrap justify-between gap-1">
            <span className="opacity-65">{t("video.date")}</span>
            <span>
              {new Date(photo.fileDate).toLocaleString(i18n.language)}
            </span>
          </div>
        )}
        {folder && (
          <div className="space-y-1">
            <p className="opacity-65">{t("mediaText.folder")}</p>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  aria-label={t("mediaText.copyFolder")}
                  className="flex w-full min-w-0 items-center gap-2 text-left hover:underline"
                  onClick={() =>
                    navigator.clipboard.writeText(folder).then(
                      () => toast.success(t("pathCopied")),
                      () => toast.error(t("copyFailed"))
                    )
                  }
                  type="button"
                >
                  <span className="line-clamp-2 min-w-0 flex-1 break-all">
                    {folder}
                  </span>
                  <Copy className="size-3.5 shrink-0" />
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-[min(28rem,calc(100dvw-1rem))] break-all">
                {t("mediaText.copyFolder")}
                <br />
                {folder}
              </TooltipContent>
            </Tooltip>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            className="h-auto max-w-full whitespace-normal text-foreground text-xs"
            onClick={() =>
              openInExplorer(photo.path).catch(() =>
                toast.error(t("mediaText.explorerFailed"))
              )
            }
            variant="outline"
          >
            <FolderOpen className="size-3.5" />
            {t("openInExplorer")}
          </Button>
          <OpenVideoButton id={photo.id} />
        </div>
      </div>
      {rows.some(([, value]) => value) && (
        <details className="group border-current/15 border-t pt-3">
          <summary className="flex cursor-pointer list-none items-center justify-between py-1 font-medium">
            {t("mediaText.technical")}
            <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
          </summary>
          <dl className="mt-3 space-y-2">
            {rows.map(
              ([label, value]) =>
                value && (
                  <div
                    className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2"
                    key={label}
                  >
                    <dt className="opacity-65">{label}</dt>
                    <dd className="text-right">{value}</dd>
                  </div>
                )
            )}
          </dl>
        </details>
      )}
    </div>
  );
}
