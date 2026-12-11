import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { openInExplorer, openLibraryVideo } from "@/actions/shell";
import { Button } from "@/components/ui/button";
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

export function VideoDetails({
  photo,
  onClose,
}: {
  photo: VideoPhoto;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const number = new Intl.NumberFormat(i18n.language, {
    maximumFractionDigits: 2,
  });
  const rows = [
    ["format", photo.format?.toUpperCase()],
    ["size", `${number.format(photo.fileSize / 1024 ** 2)} MiB`],
    [
      "resolution",
      photo.width && photo.height ? `${photo.width} × ${photo.height}` : null,
    ],
    [
      "duration",
      photo.durationMs == null ? null : formatVideoDuration(photo.durationMs),
    ],
    [
      "frameRate",
      photo.frameRate == null ? null : `${number.format(photo.frameRate)} fps`,
    ],
    ["videoCodec", photo.videoCodec],
    ["audioCodec", photo.audioCodec],
    [
      "bitrate",
      photo.videoBitrate == null
        ? null
        : `${number.format(photo.videoBitrate / 1000)} kb/s`,
    ],
    [
      "date",
      photo.fileDate
        ? new Date(photo.fileDate).toLocaleString(i18n.language)
        : null,
    ],
    ["path", photo.path],
  ];
  return (
    <section className="h-full min-w-0 overflow-auto bg-popover p-3 text-popover-foreground">
      <div className="mb-3 flex items-start justify-between gap-2">
        <h2 className="wrap-anywhere min-w-0 font-medium text-sm">
          {photo.filename}
        </h2>
        <Button onClick={onClose} size="sm" variant="ghost">
          {t("close")}
        </Button>
      </div>
      <dl className="mb-4 space-y-2 text-xs">
        {rows.map(([key, value]) =>
          value ? (
            <div
              className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2"
              key={key}
            >
              <dt className="wrap-anywhere text-muted-foreground">
                {t(`video.${key}`)}
              </dt>
              <dd className="wrap-anywhere">{value}</dd>
            </div>
          ) : null
        )}
      </dl>
      <div className="flex flex-wrap gap-2">
        <OpenVideoButton id={photo.id} />
        <Button
          onClick={() =>
            openInExplorer(photo.path).catch(() =>
              toast.error(t("video.openFailed"))
            )
          }
          variant="ghost"
        >
          {t("openInExplorer")}
        </Button>
      </div>
    </section>
  );
}
