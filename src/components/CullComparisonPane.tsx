import { useQuery } from "@tanstack/react-query";
import {
  type PointerEvent,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { cullActions } from "@/actions/cull";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useBrowseArea } from "@/hooks/use-browse-image";
import { fitImage, type ImageArea } from "@/utils/browse-image";
import {
  type ComparisonView,
  comparisonOffset,
  comparisonZoomScale,
  FIT_COMPARISON_VIEW,
} from "@/utils/cull-comparison-view";
import { type CullMediaPhoto, getCullProjectPreview } from "@/utils/cull-media";
import {
  toDuelPreviewUrl,
  toLocalMediaUrl,
  toOriginalMediaUrl,
  toPreviewUrl,
} from "@/utils/local-media-url";

import { isRawImagePath } from "@/utils/raw-formats";

export interface CullComparisonPhoto extends CullMediaPhoto, ImageArea {
  duelPreviewPath?: string | null;
  fileDate: number | null;
  filename: string;
  needsContentReview?: boolean;
}

export function cullComparisonIdentity(id: number, photo: CullComparisonPhoto) {
  const { fileDate, height, path, thumbnailPath, width } = photo;
  return {
    id,
    width,
    height,
    revision: JSON.stringify([path, thumbnailPath, fileDate]),
  };
}

const LIBRARY_ORIGINAL = /\.(?:jpe?g|png|webp|avif|gif|bmp)$/i;

interface Picture {
  original: boolean;
  url: string;
}

function useComparisonMedia(
  sessionId: number,
  itemId: number,
  photo: CullComparisonPhoto,
  inspect: boolean,
  decoded: Record<string, ImageArea | null>
) {
  const project = photo.source?.kind === "project";
  const revision = cullComparisonIdentity(itemId, photo).revision;
  const media = useQuery({
    queryKey: ["cull", "compare-media", sessionId, itemId, revision],
    queryFn: () =>
      cullActions.getPhotoMedia({ sessionId, sessionPhotoId: itemId }),
    enabled: project,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const prepared = useQuery({
    queryKey: ["cull", "compare-preview", photo.id, revision],
    queryFn: () => cullActions.ensureDuelPreview({ photoId: photo.id }),
    enabled: !(project || photo.duelPreviewPath),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const pictures: Picture[] = [];
  function add(url: string, isOriginal = false) {
    if (url && !pictures.some((picture) => picture.url === url)) {
      pictures.push({ original: isOriginal, url });
    }
  }
  if (project) {
    const preview = media.data?.previewUrl || getCullProjectPreview(photo);
    const original = media.data?.originalUrl ?? "";
    if (inspect) {
      add(original, true);
    }
    add(preview || "");
    if (!preview || decoded[preview] === null) {
      add(original, true);
    }
    return { pictures, pending: media.isFetching };
  }
  const native = LIBRARY_ORIGINAL.test(photo.path);
  const source = toOriginalMediaUrl(photo.path, revision);
  const preview = toDuelPreviewUrl(
    photo.duelPreviewPath ?? prepared.data?.duelPreviewPath
  );
  const direct = prepared.data?.strategy === "use_original";
  if (direct || (native && inspect)) {
    add(source, true);
  }
  add(preview);
  if (isRawImagePath(photo.path) && (!preview || decoded[preview] === null)) {
    add(toPreviewUrl(photo.path, revision));
  }
  add(toLocalMediaUrl(photo.thumbnailPath));
  if (!prepared.isFetching && (!preview || decoded[preview] === null)) {
    add(source, native);
  }
  return { pictures, pending: prepared.isFetching };
}

function useDecodedComparisonMedia(
  sessionId: number,
  itemId: number,
  photo: CullComparisonPhoto,
  inspect: boolean
) {
  const [decoded, setDecoded] = useState<Record<string, ImageArea | null>>({});
  const { pictures, pending } = useComparisonMedia(
    sessionId,
    itemId,
    photo,
    inspect,
    decoded
  );
  useLayoutEffect(() => {
    // An image removed at Fit must decode again if it is mounted on zoom.
    const discarded = Object.keys(decoded).filter(
      (url) => !pictures.some((picture) => picture.url === url)
    );
    if (discarded.length) {
      setDecoded((current) => {
        const next = { ...current };
        for (const url of discarded) {
          delete next[url];
        }
        return next;
      });
    }
  }, [decoded, pictures]);
  function markUnavailable(url: string) {
    setDecoded((current) => ({ ...current, [url]: null }));
  }
  async function decode(url: string, element: HTMLImageElement) {
    const ok = await element.decode().then(
      () => true,
      () => false
    );
    if (!element.isConnected) {
      return;
    }
    const { naturalWidth, naturalHeight } = element;
    setDecoded((current) => ({
      ...current,
      [url]:
        ok && naturalWidth && naturalHeight
          ? { width: naturalWidth, height: naturalHeight }
          : null,
    }));
  }
  const shown = pictures.find(({ url }) => decoded[url]);
  const unavailable =
    !(pending || shown) && pictures.every(({ url }) => decoded[url] === null);
  return { pictures, decoded, decode, markUnavailable, shown, unavailable };
}

export type ComparisonMediaState = "loading" | "ready" | "unavailable";

interface PaneProps {
  active: boolean;
  highlightActive?: boolean;
  itemId: number;
  onActivate: () => void;
  onChange: (view: ComparisonView, solo: boolean) => void;
  onInteraction?: () => void;
  onMediaState: (state: ComparisonMediaState) => void;
  onScaleChange: (scale: number) => void;
  photo: CullComparisonPhoto;
  sessionId: number;
  view: ComparisonView;
}

export function CullComparisonPane({
  active,
  itemId,
  onActivate,
  onChange,
  onScaleChange,
  onMediaState,
  onInteraction,
  highlightActive,
  photo,
  sessionId,
  view,
}: PaneProps) {
  const { t } = useTranslation();
  const viewport = useRef<HTMLDivElement>(null);
  const { area, dpr } = useBrowseArea(viewport);
  const { pictures, decoded, decode, markUnavailable, shown, unavailable } =
    useDecodedComparisonMedia(sessionId, itemId, photo, view.mode !== "fit");
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null);
  const panFrame = useRef<number | null>(null);
  const size = shown && decoded[shown.url];
  const fit = size && fitImage(size, area);
  const pixelScale = size && fit?.width ? (fit.width * dpr) / size.width : 0;
  const scale =
    view.mode === "pixels" && pixelScale > 0 ? 1 / pixelScale : view.scale;
  const width = (fit?.width ?? 0) * scale;
  const height = (fit?.height ?? 0) * scale;
  const offsetX = comparisonOffset(view.x, width, area.width);
  const offsetY = comparisonOffset(view.y, height, area.height);
  let mediaState: ComparisonMediaState =
    shown && width && height ? "ready" : "loading";
  if (unavailable) {
    mediaState = "unavailable";
  }

  useLayoutEffect(() => onScaleChange(scale), [onScaleChange, scale]);
  useLayoutEffect(() => onMediaState(mediaState), [onMediaState, mediaState]);

  function pan(event: PointerEvent<HTMLDivElement>) {
    const previous = pointer.current;
    if (!(previous && previous.id === event.pointerId && width && height)) {
      return;
    }
    pointer.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    };
    const x = comparisonOffset(
      0.5 - (offsetX + event.clientX - previous.x) / width,
      width,
      area.width
    );
    const y = comparisonOffset(
      0.5 - (offsetY + event.clientY - previous.y) / height,
      height,
      area.height
    );
    onChange(
      { ...view, x: 0.5 - x / width, y: 0.5 - y / height },
      event.shiftKey
    );
  }

  const zoomWheel = useEffectEvent((event: WheelEvent) => {
    if (!(width && height && event.deltaY)) {
      return;
    }
    event.preventDefault();
    onInteraction?.();
    onActivate();
    const next = comparisonZoomScale(
      scale,
      event.deltaY > 0 ? -1 : 1,
      event.ctrlKey ? Math.abs(event.deltaY) / 16 : 1
    );
    if (next === scale) {
      return;
    }
    const rect = viewport.current?.getBoundingClientRect();
    if (!rect) {
      return;
    }
    const x = event.clientX - rect.left - area.width / 2;
    const y = event.clientY - rect.top - area.height / 2;
    const ratio = next / scale;
    onChange(
      next === 1
        ? FIT_COMPARISON_VIEW
        : {
            mode: "zoom",
            scale: next,
            x: 0.5 - (x - (x - offsetX) * ratio) / (width * ratio),
            y: 0.5 - (y - (y - offsetY) * ratio) / (height * ratio),
          },
      event.shiftKey
    );
  });

  useEffect(() => {
    const element = viewport.current;
    function resetPointer() {
      const id = pointer.current?.id;
      pointer.current = null;
      if (panFrame.current !== null) {
        cancelAnimationFrame(panFrame.current);
        panFrame.current = null;
      }
      if (id !== undefined && element?.hasPointerCapture(id)) {
        element.releasePointerCapture(id);
      }
    }
    const wheelListener = (event: WheelEvent) => zoomWheel(event);
    element?.addEventListener("wheel", wheelListener, { passive: false });
    window.addEventListener("blur", resetPointer);
    return () => {
      element?.removeEventListener("wheel", wheelListener);
      window.removeEventListener("blur", resetPointer);
      resetPointer();
    };
  }, []);

  const percent = Math.round(scale * pixelScale * 100);
  const pendingOriginal = pictures.some(
    ({ original, url }) => original && decoded[url] === undefined
  );
  const qualityKey = shown?.original
    ? "cullCompareOriginal"
    : "cullComparePreview";
  return (
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions lint/a11y/useSemanticElements: The labeled viewport pans and zooms, and contains no form fields.
    <div
      aria-label={photo.filename}
      className={`group/viewport relative h-full min-h-0 min-w-0 touch-none overflow-hidden bg-black focus-visible:outline-none ${scale > 1 ? "cursor-grab active:cursor-grabbing" : ""}`}
      data-active={active}
      data-media-state={mediaState}
      data-testid="cull-comparison-pane"
      data-view={view.mode}
      onDoubleClick={(event) => {
        if (!(width && height)) {
          return;
        }
        onInteraction?.();
        onActivate();
        if (view.mode === "pixels") {
          onChange(FIT_COMPARISON_VIEW, event.shiftKey);
          return;
        }
        const rect = event.currentTarget.getBoundingClientRect();
        const x =
          (event.clientX - rect.left - area.width / 2 - offsetX) / width + 0.5;
        const y =
          (event.clientY - rect.top - area.height / 2 - offsetY) / height + 0.5;
        onChange(
          {
            mode: "pixels",
            scale: pixelScale ? 1 / pixelScale : 1,
            x: Math.max(0, Math.min(1, x)),
            y: Math.max(0, Math.min(1, y)),
          },
          event.shiftKey
        );
      }}
      onFocus={onActivate}
      onLostPointerCapture={() => {
        pointer.current = null;
      }}
      onPointerCancel={() => {
        pointer.current = null;
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) {
          return;
        }
        onActivate();
        if (scale > 1) {
          onInteraction?.();
          pointer.current = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
        }
      }}
      onPointerMove={(event) => {
        if (pointer.current?.id !== event.pointerId) {
          return;
        }
        if (panFrame.current !== null) {
          cancelAnimationFrame(panFrame.current);
        }
        panFrame.current = requestAnimationFrame(() => {
          panFrame.current = null;
          pan(event);
        });
      }}
      ref={viewport}
      role="group"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: The image viewport is a keyboard zoom target.
      tabIndex={0}
    >
      {pictures.map(({ url }) => (
        <img
          alt={shown?.url === url ? photo.filename : ""}
          aria-hidden={shown?.url !== url}
          className="pointer-events-none absolute top-1/2 left-1/2 max-h-none max-w-none select-none"
          decoding="async"
          draggable={false}
          height={height}
          key={url}
          onError={() => markUnavailable(url)}
          onLoad={({ currentTarget }) => decode(url, currentTarget)}
          src={url}
          style={{
            height,
            width,
            transform: `translate(-50%, -50%) translate(${offsetX}px, ${offsetY}px)`,
            visibility: shown?.url === url ? "visible" : "hidden",
          }}
          width={width}
        />
      ))}
      {shown ? (
        <span
          className="pointer-events-none absolute top-1 left-1 max-w-full rounded bg-black/75 px-1.5 py-0.5 text-white text-xs group-focus-visible/viewport:ring-2 group-focus-visible/viewport:ring-white"
          data-testid="cull-comparison-quality"
        >
          {active && highlightActive && (
            <span data-testid="cull-comparison-active-side">
              {t("cullCompareActiveSide")} ·{" "}
            </span>
          )}
          {t(qualityKey)}{" "}
          {Math.abs(scale * pixelScale - 1) < 0.001 ? "1:1" : `${percent}%`}
          {pendingOriginal && ` · ${t("cullCompareLoadingOriginal")}`}
        </span>
      ) : (
        <div className="absolute inset-0 flex items-center justify-center p-2 text-center text-sm text-white group-focus-visible/viewport:ring-2 group-focus-visible/viewport:ring-white group-focus-visible/viewport:ring-inset">
          {unavailable ? (
            t("cullPhotoUnavailable")
          ) : (
            <LoadingSpinner size="md" variant="overlay" />
          )}
        </div>
      )}
    </div>
  );
}
