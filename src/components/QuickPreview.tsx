// biome-ignore-all lint/a11y/noStaticElementInteractions: scoped component lint cleanup preserves existing UI behavior
// biome-ignore-all lint/a11y/noNoninteractiveElementInteractions: scoped component lint cleanup preserves existing UI behavior
// biome-ignore-all lint/a11y/useKeyWithClickEvents: scoped component lint cleanup preserves existing UI behavior
import { useLocation, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Film, Play, X } from "lucide-react";
import {
  type MouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { Expand } from "@/components/icons/expand";
import { IconMotionTrigger } from "@/components/icons/icon-motion";
import { isLibrarySourceUnavailable } from "@/components/LibraryPhotoStatus";
import {
  PreviewContextMenu,
  type PreviewMenuState,
} from "@/components/PreviewContextMenu";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipPortalProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { VideoPlayer } from "@/components/VideoPlayer";
import {
  useBrowseArea,
  useBrowsePlaceholder,
  useBrowsePrefetch,
  useBrowseTiming,
} from "@/hooks/use-browse-image";
import { useGifPlayer } from "@/hooks/use-gif-player";
import { useLightboxImage } from "@/hooks/use-lightbox-image";
import { useModalFocusTrap } from "@/hooks/use-modal-focus-trap";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { ipc } from "@/ipc/manager";
import type { LibraryPhotoStatus } from "@/types/library-reliability";
import { formatVideoDuration, type MediaType } from "@/types/media";
import {
  browseMedia,
  browsePhotoKey,
  type ImageArea,
} from "@/utils/browse-image";
import { getDateLocale } from "@/utils/date-locale";
import {
  ensureGalleryPhotos,
  getGalleryDataVersion,
  subscribeGalleryData,
} from "@/utils/gallery-data-source";
import { toVideoCoverUrl } from "@/utils/local-media-url";
import {
  classifyMedia,
  requiresStaticFrameWarning,
} from "@/utils/media-capabilities";
import { navigationLabel } from "@/utils/media-labels";

interface QuickPreviewPhoto extends LibraryPhotoStatus {
  animationFrameCount?: number | null;
  durationMs?: number | null;
  fileDate?: number | null;
  filename: string;
  fileSize?: number | null;
  format?: string | null;
  height: number;
  id: number;
  mediaType?: MediaType;
  path: string;
  thumbnailPath?: string | null;
  thumbnailVersion?: string;
  width: number;
}

interface QuickPreviewProps {
  index?: number;
  onClose: () => void;
  onNavigate: (direction: -1 | 1) => void;
  onOpenLightbox?: () => void;
  photo: QuickPreviewPhoto;
  photos?: readonly QuickPreviewPhoto[];
  total?: number;
}

export function QuickPreview({
  photo,
  photos,
  onClose,
  onNavigate,
  onOpenLightbox,
  index,
  total,
}: QuickPreviewProps) {
  const { area, dpr } = useBrowseArea();
  const [readyPhoto, setReadyPhoto] = useState("");
  const photoKey = browsePhotoKey(photo);
  useBrowsePrefetch(
    photos ?? [],
    index ?? 0,
    area,
    dpr,
    Boolean(photos) && photo.mediaType !== "video",
    false,
    readyPhoto === photoKey
  );
  useSyncExternalStore(subscribeGalleryData, getGalleryDataVersion);
  useEffect(() => {
    ensureGalleryPhotos([photo]).catch(() => undefined);
  }, [photo]);
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const returnIndex = useLocation({
    select: (location) => location.state.__TSR_index,
  });
  const reduceMotion = useReducedMotion();
  const containerRef = useRef<HTMLDivElement>(null);
  const [previewMenu, setPreviewMenu] = useState<PreviewMenuState>({
    open: false,
    photoPath: null,
    x: 0,
    y: 0,
  });
  const [animState, setAnimState] = useState<
    "entering" | "visible" | "exiting"
  >("entering");
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closedRef = useRef(false);
  const finishClose = useCallback(() => {
    if (!closedRef.current) {
      closedRef.current = true;
      onCloseRef.current();
    }
  }, []);
  const onNavigateRef = useRef(onNavigate);
  onNavigateRef.current = onNavigate;
  const onOpenLightboxRef = useRef(onOpenLightbox);
  onOpenLightboxRef.current = onOpenLightbox;
  const previewMenuOpenRef = useRef(previewMenu.open);
  previewMenuOpenRef.current = previewMenu.open;

  // ── 入场动画 ──────────────────────────────────────────────────
  useEffect(() => {
    if (reduceMotion) {
      setAnimState("visible");
      return;
    }
    setAnimState("entering");
    const raf = requestAnimationFrame(() => {
      requestAnimationFrame(() =>
        setAnimState((current) => (current === "exiting" ? current : "visible"))
      );
    });
    return () => cancelAnimationFrame(raf);
  }, [reduceMotion]);

  useEffect(() => {
    if (animState !== "exiting") {
      return;
    }
    // Escape may arrive before the entry transition starts, leaving no transitionend.
    const timer = setTimeout(finishClose, 220);
    return () => clearTimeout(timer);
  }, [animState, finishClose]);

  function handleClose() {
    if (animState === "exiting") {
      return;
    }
    if (reduceMotion) {
      finishClose();
      return;
    }
    setAnimState("exiting");
  }
  const handleCloseRef = useRef(handleClose);
  handleCloseRef.current = handleClose;

  useModalFocusTrap({
    active: true,
    containerRef,
    initialFocus: "container",
    onEscape: () => {
      if (previewMenu.open) {
        setPreviewMenu((menu) => ({ ...menu, open: false }));
      } else {
        handleClose();
      }
    },
  });

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (previewMenuOpenRef.current) {
        return;
      }
      if (e.key === " " || e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        handleCloseRef.current();
      } else if (
        e.key === "Enter" &&
        onOpenLightboxRef.current &&
        !(e.target instanceof Element && e.target.closest("button"))
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onOpenLightboxRef.current();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onNavigateRef.current(-1);
      } else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onNavigateRef.current(1);
      }
    }
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, []);

  const dateStr = photo.fileDate
    ? new Date(photo.fileDate).toLocaleDateString(
        getDateLocale(i18n.language),
        {
          year: "numeric",
          month: "long",
          day: "numeric",
        }
      )
    : null;

  return (
    <div
      aria-label={t("quickPreviewTitle")}
      aria-modal="true"
      className={`fixed inset-0 z-[200] flex items-center justify-center overflow-hidden bg-black/80 p-2 outline-none ${
        reduceMotion
          ? ""
          : "backdrop-blur-sm transition-all duration-200 ease-out"
      } ${animState === "visible" ? "opacity-100" : "opacity-0"}`}
      data-overlay-kind="quick-preview"
      data-wander-blocking="true"
      onClick={handleClose}
      onTransitionEnd={(event) => {
        if (event.target === event.currentTarget && animState === "exiting") {
          finishClose();
        }
      }}
      ref={containerRef}
      role="dialog"
      tabIndex={-1}
    >
      <TooltipPortalProvider containerRef={containerRef}>
        <div
          className={`relative flex max-h-[calc(100dvh-1rem)] min-h-0 max-w-[calc(100vw-1rem)] flex-col items-center ${
            reduceMotion ? "" : "transition-all duration-200 ease-out"
          } ${
            animState === "visible"
              ? "translate-y-0 scale-100 opacity-100"
              : "translate-y-2 scale-95 opacity-0"
          }`}
          onClick={(e) => e.stopPropagation()}
        >
          {photo.mediaType === "video" ? (
            <QuickVideoPreview
              active={animState !== "exiting"}
              key={photo.id}
              photo={photo}
            />
          ) : (
            <QuickPreviewImage
              area={area}
              dpr={dpr}
              key={photoKey}
              onContextMenu={(e) => {
                e.preventDefault();
                setPreviewMenu({
                  open: true,
                  photoPath: photo.path,
                  staticFrame: requiresStaticFrameWarning(photo),
                  sourceUnavailable: isLibrarySourceUnavailable(
                    photo.sourceStatus
                  ),
                  x: e.clientX,
                  y: e.clientY,
                });
              }}
              onReady={setReadyPhoto}
              onResolve={() => {
                finishClose();
                navigate({
                  to: "/settings/library",
                  search: { photoId: photo.id },
                  state: { libraryReturnIndex: returnIndex },
                });
              }}
              photo={photo}
            />
          )}
          <div className="mt-3 flex max-w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[12px] text-white/70">
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  className="max-w-[min(24rem,70vw)] truncate font-medium text-white/90"
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: truncated filename must expose its Tooltip to keyboard users
                  tabIndex={0}
                >
                  {photo.filename}
                </span>
              </TooltipTrigger>
              <TooltipContent className="max-w-[min(28rem,calc(100vw-1rem))] break-all">
                {photo.filename}
              </TooltipContent>
            </Tooltip>
            <span className="shrink-0">
              {photo.width} × {photo.height}
            </span>
            {photo.mediaType === "video" && photo.durationMs != null && (
              <span className="shrink-0 tabular-nums">
                {formatVideoDuration(photo.durationMs)}
              </span>
            )}
            {dateStr && <span className="shrink-0">{dateStr}</span>}
          </div>
          <div className="mt-2 flex max-w-full flex-wrap items-center justify-center gap-2">
            <PreviewControl
              disabled={index === 0}
              label={navigationLabel(t, photo, "previous")}
              onClick={() => onNavigate(-1)}
            >
              <ArrowLeft className="h-4 w-4" />
            </PreviewControl>
            {index !== undefined && total !== undefined && (
              <span
                aria-live="polite"
                className="text-[12px] text-white/80 tabular-nums"
              >
                {index + 1} / {total}
              </span>
            )}
            <PreviewControl
              disabled={
                index !== undefined && total !== undefined && index >= total - 1
              }
              label={navigationLabel(t, photo, "next")}
              onClick={() => onNavigate(1)}
            >
              <ArrowRight className="h-4 w-4" />
            </PreviewControl>
            {onOpenLightbox && (
              <PreviewControl
                label={t("quickPreviewOpenLightbox")}
                onClick={onOpenLightbox}
              >
                <Expand className="h-4 w-4" />
              </PreviewControl>
            )}
            <PreviewControl label={t("close")} onClick={handleClose}>
              <X className="h-4 w-4" />
            </PreviewControl>
          </div>
          <div className="mt-2 max-w-full text-center text-[11px] text-white/40">
            {t("quickPreviewHelp")}
          </div>
        </div>
        <PreviewContextMenu
          menu={previewMenu}
          onClose={() => setPreviewMenu((prev) => ({ ...prev, open: false }))}
          onOpenExplorer={async (path) => {
            await ipc.client.shell.openInExplorer({ path });
          }}
        />
      </TooltipPortalProvider>
    </div>
  );
}

function PreviewControl({
  children,
  disabled,
  label,
  onClick,
}: {
  children: React.ReactNode;
  disabled?: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <IconMotionTrigger asChild disabled={disabled}>
          <button
            aria-label={label}
            className="flex h-8 w-8 items-center justify-center rounded-md bg-white/10 text-white/90 hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-white disabled:opacity-30"
            disabled={disabled}
            onClick={onClick}
            type="button"
          >
            {children}
          </button>
        </IconMotionTrigger>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

const VIDEO_PREVIEW_SIZE =
  "max-h-[min(72dvh,calc(100dvh-10rem))] max-w-[90dvw]";

function QuickVideoPreview({
  active,
  photo,
}: {
  active: boolean;
  photo: QuickPreviewPhoto;
}) {
  const { t } = useTranslation();
  const [playing, setPlaying] = useState(false);
  if (playing && active) {
    return (
      <VideoPlayer
        className={`${VIDEO_PREVIEW_SIZE} h-auto w-auto rounded-lg`}
        photo={photo}
      />
    );
  }
  return (
    <div className="relative grid min-h-0 place-items-center">
      <QuickVideoCover key={photo.thumbnailPath} photo={photo} />
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            aria-label={t("play")}
            className="absolute grid size-12 place-items-center rounded-full bg-black/65 text-white hover:bg-black/85 focus-visible:outline-2 focus-visible:outline-white"
            disabled={!active}
            onClick={() => setPlaying(true)}
            type="button"
          >
            <Play aria-hidden className="size-5" fill="currentColor" />
          </button>
        </TooltipTrigger>
        <TooltipContent>{t("play")}</TooltipContent>
      </Tooltip>
    </div>
  );
}

function QuickVideoCover({ photo }: { photo: QuickPreviewPhoto }) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const src = toVideoCoverUrl(photo.id, photo.thumbnailPath);
  return src && !failed ? (
    <img
      alt={photo.filename}
      className={`${VIDEO_PREVIEW_SIZE} h-auto w-auto rounded-lg object-contain`}
      height={photo.height || 9}
      onError={() => setFailed(true)}
      src={src}
      width={photo.width || 16}
    />
  ) : (
    <div className="flex h-32 w-48 max-w-full items-end justify-center gap-1.5 rounded-lg bg-white/10 pb-3 text-sm text-white/75">
      <Film aria-hidden className="size-4" />
      {t("video.video")}
    </div>
  );
}

// A new image identity owns fresh load/error state; late events cannot affect its successor.
function fallbackSource(
  photo: QuickPreviewPhoto,
  media: ReturnType<typeof browseMedia>
) {
  return !requiresStaticFrameWarning(photo) &&
    media.original &&
    media.original !== media.fit
    ? media.original
    : null;
}
function useQuickGif(
  photo: QuickPreviewPhoto,
  ready: boolean,
  media: ReturnType<typeof browseMedia>
) {
  const reduced = useReducedMotion();
  const animate =
    ready &&
    !media.unavailable &&
    classifyMedia(photo) === "gif-animated" &&
    !reduced &&
    (photo.fileSize ?? Number.POSITIVE_INFINITY) <= 30 * 1024 ** 2 &&
    photo.width * photo.height * (photo.animationFrameCount ?? 0) <=
      100_000_000;
  const gif = useGifPlayer(animate ? media.original : "", animate);
  return { animate, gif };
}
function QuickPreviewImage({
  photo,
  area,
  dpr,
  onContextMenu,
  onReady,
  onResolve,
}: {
  photo: QuickPreviewPhoto;
  area: ImageArea;
  dpr: number;
  onResolve: () => void;
  onReady: (key: string) => void;
  onContextMenu: (event: MouseEvent<HTMLImageElement>) => void;
}) {
  const { t } = useTranslation();
  const [srcKey, setSrcKey] = useState(0);
  const media = browseMedia(photo, area, dpr, srcKey > 0);
  const ready = area.width > 0 && area.height > 0;
  const { animate, gif } = useQuickGif(photo, ready, media);
  const fit = useLightboxImage({
    enabled: ready,
    photoId: photo.id,
    retry: srcKey,
    src: media.fit,
  });
  const fallback = useLightboxImage({
    enabled: fit.error,
    photoId: photo.id,
    retry: srcKey,
    src: fallbackSource(photo, media),
  });
  const placeholder = useBrowsePlaceholder(
    media.unavailable ? undefined : photo,
    media.fit,
    fit.loaded,
    media.fit
  );
  const preview = useLightboxImage({
    enabled: Boolean(placeholder) && !fit.loaded && !fallback.loaded,
    photoId: photo.id,
    retry: 0,
    src: placeholder,
  });
  const loaded = gif.ready || fit.loaded || preview.loaded || fallback.loaded;
  const clear = gif.ready || fit.loaded || fallback.loaded;
  const key = browsePhotoKey(photo);
  useLayoutEffect(() => {
    if (clear) {
      onReady(key);
    }
  }, [clear, key, onReady]);
  const imgError =
    !gif.ready &&
    fit.error &&
    (!fallback.request.src || fallback.error) &&
    (!preview.request.src || preview.error);
  useBrowseTiming(key, loaded, clear);
  const retry = () => setSrcKey((key) => key + 1);
  return (
    <div className="relative grid min-h-0 max-w-full place-items-center">
      {imgError ? (
        <div className="flex max-w-full flex-col items-center gap-3 rounded-[8px] bg-muted/20 p-6 sm:p-12">
          <span className="text-[14px] text-white/60">
            {t(
              isLibrarySourceUnavailable(photo.sourceStatus)
                ? "libraryReliability.previewUnavailable"
                : "cullImageLoadError"
            )}
          </span>
          <button
            className="rounded-[6px] bg-white/10 px-3 py-1.5 text-[12px] text-white/80 hover:bg-white/20"
            onClick={() => {
              if (media.unavailable) {
                onResolve();
                return;
              }
              retry();
            }}
            type="button"
          >
            {t(media.unavailable ? "libraryReliability.goToSettings" : "retry")}
          </button>
        </div>
      ) : (
        [preview, fit, fallback].map((frame) => {
          if (!(frame.request.enabled && frame.request.src)) {
            return null;
          }
          return (
            <img
              alt={frame.loaded ? photo.filename : ""}
              className={`col-start-1 row-start-1 max-h-[72dvh] min-h-0 max-w-[90dvw] rounded-[8px] object-contain [@media(max-height:560px)]:max-h-[calc(100dvh-9rem)] ${frame.loaded && !gif.ready ? "opacity-100" : "pointer-events-none opacity-0"}`}
              data-browse-frame={frame === preview ? "placeholder" : "clear"}
              data-browse-visible={frame.loaded || undefined}
              draggable={!media.unavailable}
              height={photo.height ?? 1}
              key={`${frame.request.src}:${frame.request.retry}`}
              onContextMenu={onContextMenu}
              onDragStart={(event) => {
                event.preventDefault();
                if (!media.unavailable) {
                  window.electronAPI?.startDrag?.(photo.path);
                }
              }}
              ref={frame.ref}
              width={photo.width ?? 1}
            />
          );
        })
      )}
      {animate && (
        <canvas
          aria-label={photo.filename}
          className={`pointer-events-none col-start-1 row-start-1 max-h-[72dvh] max-w-[90dvw] rounded-[8px] object-contain [@media(max-height:560px)]:max-h-[calc(100dvh-9rem)] ${gif.ready ? "" : "opacity-0"}`}
          data-quick-gif={gif.ready || undefined}
          ref={gif.canvas}
          role="img"
        />
      )}
      {loaded && media.unavailable && (
        <p className="absolute bottom-2 rounded bg-popover/90 px-2 py-1 text-popover-foreground text-xs">
          {t("libraryReliability.detail.cached")}
        </p>
      )}
      {preview.loaded && fit.error && !fallback.loaded && (
        <button
          className="absolute bottom-2 rounded bg-popover/90 px-2 py-1 text-popover-foreground text-xs"
          onClick={retry}
          type="button"
        >
          {t("retry")}
        </button>
      )}
      {!(loaded || imgError) && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <LoadingSpinner size="xl" variant="overlay" />
        </div>
      )}
    </div>
  );
}
