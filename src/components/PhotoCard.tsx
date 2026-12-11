// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: scoped component lint cleanup preserves existing UI behavior

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { animateFavoriteIcon } from "@/components/icons/icon-motion";
import {
  isLibrarySourceUnavailable,
  LibraryPhotoStatusBadge,
} from "@/components/LibraryPhotoStatus";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { canHoverGif, useGifHover } from "@/hooks/use-gif-hover";
import { useGalleryThumbnail } from "@/hooks/useGalleryThumbnail";
import type { LibraryPhotoStatus } from "@/types/library-reliability";
import { formatVideoDuration, type MediaType } from "@/types/media";
import type { SearchMatch } from "@/types/photo";
import { browsePhotoKey } from "@/utils/browse-image";
import { recordGalleryMediaStat } from "@/utils/gallery-perf";
import type { ImagePriority } from "@/utils/image-scheduler";
import {
  previewRepairVersion,
  toGalleryThumbnailUrl,
  toLocalMediaUrl,
  toOriginalMediaUrl,
  toVideoCoverUrl,
} from "@/utils/local-media-url";
import { RecentlyViewedBadge } from "./RecentlyViewedBadge";

export interface FaceOverlay {
  height: number;
  label?: string;
  width: number;
  x: number;
  y: number;
}

export function getFaceOverlayStyle(
  faceOverlay: FaceOverlay,
  photoWidth: number,
  photoHeight: number,
  containerAspect: number
): React.CSSProperties {
  const imageAspect = photoWidth / Math.max(photoHeight, 1);
  if (imageAspect > containerAspect) {
    const renderedWidth = imageAspect / containerAspect;
    const crop = (renderedWidth - 1) / 2;
    return {
      height: `${Math.max(0, faceOverlay.height) * 100}%`,
      left: `${(faceOverlay.x * renderedWidth - crop) * 100}%`,
      top: `${Math.max(0, faceOverlay.y) * 100}%`,
      width: `${Math.max(0, faceOverlay.width) * renderedWidth * 100}%`,
    };
  }
  const renderedHeight = containerAspect / imageAspect;
  const crop = (renderedHeight - 1) / 2;
  return {
    height: `${Math.max(0, faceOverlay.height) * renderedHeight * 100}%`,
    left: `${Math.max(0, faceOverlay.x) * 100}%`,
    top: `${(faceOverlay.y * renderedHeight - crop) * 100}%`,
    width: `${Math.max(0, faceOverlay.width) * 100}%`,
  };
}

interface PhotoCardProps extends LibraryPhotoStatus {
  animationDurationMs?: number | null;
  animationFrameCount?: number | null;
  deleting?: boolean;
  disableDrag?: boolean;
  dominantColors?: string | null;
  durationMs?: number | null;
  faceOverlay?: FaceOverlay;
  faceOverlays?: FaceOverlay[];
  faceOverlaysVisible?: boolean;
  filename: string;
  fileSize?: number;
  getDragIds?: (id: number) => number[];
  height: number;
  id: number;
  imageHeight?: number;
  imageIdle?: boolean;
  imagePriority?: ImagePriority;
  imageVisible?: boolean;
  imageWidth?: number;
  isFavorite?: boolean;
  isSelected: boolean;
  loading?: "eager" | "lazy";
  match?: SearchMatch;
  mediaType?: MediaType;
  onClick: (id: number, event: React.MouseEvent) => void;
  onDoubleClick: (id: number) => void;
  onNameFace?: (id: number) => void;
  onToggleFavorite?: (id: number) => void;
  path: string;
  queryGeneration?: string;
  recentlyViewed?: boolean;
  recentlyViewedPulseActive?: boolean;
  recentlyViewedPulseKey?: number;
  renderImage?: boolean;
  requestImage?: boolean;
  searchQuery?: string;
  selectionInset?: boolean;
  /** 本次语义搜索最佳匹配的原始余弦相似度，用于把 score 归一化为相对百分比（最佳=100%） */
  semanticTopSimilarity?: number;
  thumbnailPath: string | null;
  thumbnailSmallPath?: string | null;
  thumbnailVersion?: string;
  width: number;
}

interface PhotoCardImageProps {
  draggable?: boolean;
  filename: string;
  hasThumbnail: boolean;
  height: number;
  hiddenByAnimation?: boolean;
  loading: "eager" | "lazy";
  onDisplayed?: () => void;
  onError: () => void;
  preserveLoaded?: boolean;
  renderImage: boolean;
  srcSet?: string;
  url: string;
  width: number;
}

const SINGLE_CLICK_DELAY_MS = 250;

/**
 * 向后兼容的无操作函数。
 *
 * 旧版 PhotoCard 使用自定义 imageLoadState 缓存来控制图片加载状态；
 * 重构后完全依赖浏览器原生 HTTP 缓存和 <img> 生命周期。
 * 保留此导出以避免现有 import 语句编译报错。
 * 缓存刷新由 HTTP Cache-Control 头和 TanStack Query 的数据失效机制接管。
 */
export function clearImageLoadCache(): void {
  // no-op：缓存由浏览器原生层和 QueryClient 管理
}

function HighlightText({ text, query }: { text: string; query?: string }) {
  if (!query) {
    return <>{text}</>;
  }
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) {
    return <>{text}</>;
  }
  return (
    <>
      {text.slice(0, idx)}
      <mark className="rounded-[4px] bg-primary/40 text-foreground">
        {text.slice(idx, idx + query.length)}
      </mark>
      {text.slice(idx + query.length)}
    </>
  );
}

function FaceOverlayBox({
  containerAspect,
  faceOverlay,
  faceOverlaysVisible,
  photoHeight,
  photoWidth,
}: {
  containerAspect: number;
  faceOverlay: FaceOverlay;
  faceOverlaysVisible: boolean;
  photoHeight: number;
  photoWidth: number;
}) {
  return (
    <div
      aria-label={faceOverlay.label ?? "人脸位置"}
      className={`pointer-events-none absolute rounded border-2 border-primary shadow-[0_0_0_1px_rgba(255,255,255,0.5)] transition-opacity duration-200 ${faceOverlaysVisible ? "opacity-100" : "opacity-0"}`}
      role="img"
      style={getFaceOverlayStyle(
        faceOverlay,
        photoWidth,
        photoHeight,
        containerAspect
      )}
    >
      {faceOverlay.label && (
        <span className="absolute -top-5 left-0 whitespace-nowrap rounded bg-primary px-1.5 py-0.5 text-[10px] text-primary-foreground">
          {faceOverlay.label}
        </span>
      )}
    </div>
  );
}

function PhotoCardImage({
  onDisplayed,
  preserveLoaded = false,
  draggable,
  filename,
  hasThumbnail,
  hiddenByAnimation,
  height,
  loading,
  onError,
  renderImage,
  srcSet,
  url,
  width,
}: PhotoCardImageProps) {
  const imageRef = useRef<HTMLImageElement>(null);
  const [loadState, setLoadState] = useState<"loading" | "cached" | "loaded">(
    "loading"
  );
  const loaded = loadState !== "loading";

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new source must re-check the image even when the ref stays stable
  useLayoutEffect(() => {
    const image = imageRef.current;
    // Cached thumbnails can already be decoded before their new load event.
    // Reveal them before paint when switching back to the photo gallery.
    if (
      hasThumbnail &&
      renderImage &&
      image?.complete &&
      image.naturalWidth > 0
    ) {
      // A state updater can replay during a later render. Acknowledge only
      // here, after commit, so replay cannot release a newer image request.
      onDisplayed?.();
      setLoadState("cached");
      return;
    }
    setLoadState((current) => {
      if (
        preserveLoaded &&
        hasThumbnail &&
        renderImage &&
        current !== "loading"
      ) {
        return current;
      }
      return "loading";
    });
  }, [hasThumbnail, renderImage, srcSet, url, preserveLoaded, onDisplayed]);

  if (!(hasThumbnail && renderImage)) {
    return (
      <div className="absolute inset-0 bg-muted/15">
        <div className="absolute inset-0 bg-gradient-to-br from-foreground/[0.03] to-transparent" />
      </div>
    );
  }

  return (
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: image load state controls the thumbnail reveal transition
    <img
      alt={filename}
      className={`h-full w-full object-cover ${hiddenByAnimation ? "invisible" : ""} ${
        loadState === "cached"
          ? "transition-none"
          : "transition-opacity duration-150 motion-reduce:transition-none"
      } ${loaded ? "opacity-100" : "opacity-0"}`}
      data-load-state={loaded ? "loaded" : "loading"}
      decoding="async"
      draggable={draggable}
      fetchPriority={loading === "eager" ? "high" : "auto"}
      height={height || undefined}
      loading={loading}
      onError={onError}
      onLoad={() => {
        onDisplayed?.();
        setLoadState((current) => (current === "cached" ? current : "loaded"));
      }}
      ref={imageRef}
      sizes="(max-width: 900px) 160px, 220px"
      src={url}
      srcSet={srcSet}
      width={width || undefined}
    />
  );
}

export const PhotoCard = memo(function PhotoCard({
  animationDurationMs,
  animationFrameCount,
  fileSize,
  id,
  imagePriority = 0,
  requestImage = true,
  imageWidth,
  imageHeight,
  imageVisible,
  imageIdle,
  path,
  disableDrag: preventDrag = false,
  sourceStatus,
  refreshStatus,
  thumbnailPath,
  thumbnailSmallPath,
  thumbnailVersion,
  mediaType,
  durationMs,
  loading = "lazy",
  dominantColors,
  filename,
  width,
  height,
  isSelected,
  getDragIds,
  isFavorite,
  deleting,
  faceOverlay,
  faceOverlays,
  faceOverlaysVisible = true,
  searchQuery,
  selectionInset = false,
  match,
  semanticTopSimilarity,
  renderImage = true,
  queryGeneration,
  recentlyViewed = false,
  recentlyViewedPulseActive = false,
  recentlyViewedPulseKey = 0,
  onClick,
  onDoubleClick,
  onNameFace,
  onToggleFavorite,
}: PhotoCardProps) {
  const { t } = useTranslation();
  const sourceUnavailable = isLibrarySourceUnavailable(sourceStatus);
  const disableDrag = preventDrag || sourceUnavailable;
  const isVideo = mediaType === "video";
  const animatedGif = (animationFrameCount ?? 0) > 1;
  const gifHover = useGifHover(
    animatedGif ? toOriginalMediaUrl(path, thumbnailVersion) : "",
    renderImage &&
      requestImage &&
      imageVisible !== false &&
      canHoverGif({
        animationFrameCount,
        fileSize,
        height,
        sourceStatus,
        width,
      })
  );
  const [retryCount, setRetryCount] = useState(0);
  const managed = !isVideo && Boolean(toGalleryThumbnailUrl(id, 256));
  const gallery = useGalleryThumbnail({
    id,
    version: `${id}:${width}:${height}:${retryCount}${previewRepairVersion(thumbnailPath)}${sourceUnavailable ? ":cached" : ""}`,
    sourceVersion: thumbnailVersion,
    sourceKey: path,
    sourceAspect: width > 0 && height > 0 ? width / height : 0,
    requestImage,
    layoutWidth: imageWidth,
    layoutHeight: imageHeight,
    visible: imageVisible,
    idle: imageIdle,
    width: 220,
    height: 220 / Math.max(0.6, Math.min(3, width / (height || 1))),
    enabled: managed && renderImage,
    priority: imagePriority,
    generation: queryGeneration,
  });
  // ── URL 计算 ──────────────────────────────────────────────────────
  // toLocalMediaUrl 现在是同步函数（端口由 preload 在窗口创建时注入），
  // URL 在组件生命周期内稳定不变。
  const url = useMemo(() => {
    if (isVideo) {
      return toVideoCoverUrl(id, thumbnailPath);
    }
    let base = gallery.url;
    if (!managed) {
      base = thumbnailPath ? toLocalMediaUrl(thumbnailPath) : "";
    }
    return base && !managed && retryCount > 0
      ? `${base}${base.includes("?") ? "&" : "?"}retry=${retryCount}`
      : base;
  }, [id, isVideo, thumbnailPath, retryCount, managed, gallery.url]);
  const hasThumbnail = Boolean(url);
  const srcSet = useMemo(() => {
    if (isVideo || managed || !(thumbnailSmallPath && thumbnailPath)) {
      return undefined;
    }
    const smallUrl = toLocalMediaUrl(thumbnailSmallPath);
    const mediumUrl = toLocalMediaUrl(thumbnailPath);
    return `${smallUrl} 256w, ${mediumUrl} 512w`;
  }, [isVideo, thumbnailSmallPath, thumbnailPath, managed]);

  const [imgError, setImgError] = useState(false);
  useEffect(() => {
    if (gallery.failed) {
      setImgError(true);
    } else if (gallery.url) {
      setImgError(false);
    }
  }, [gallery.failed, gallery.url]);
  const [isRecentlyViewedPulseActive, setIsRecentlyViewedPulseActive] =
    useState(false);

  useEffect(() => {
    const shouldPulse =
      recentlyViewed &&
      recentlyViewedPulseActive &&
      recentlyViewedPulseKey >= 0;
    if (!shouldPulse) {
      setIsRecentlyViewedPulseActive(false);
      return;
    }

    setIsRecentlyViewedPulseActive(true);
    const timeout = window.setTimeout(() => {
      setIsRecentlyViewedPulseActive(false);
    }, 1500);
    return () => window.clearTimeout(timeout);
  }, [recentlyViewed, recentlyViewedPulseActive, recentlyViewedPulseKey]);

  // ── 主色提取 ──────────────────────────────────────────────────────
  const bgColor = useMemo(() => {
    if (!dominantColors) {
      return undefined;
    }
    try {
      const colors: { hex: string; weight: number }[] =
        JSON.parse(dominantColors);
      if (colors.length > 0) {
        return colors[0].hex;
      }
    } catch {
      /* corrupt JSON — fall back */
    }
    return undefined;
  }, [dominantColors]);

  const searchMatchLabel = useMemo(() => {
    if (!match) {
      return null;
    }
    // 相对本次搜索最佳匹配归一化（最佳=100%），避免 SigLIP 原始余弦
    // 绝对分数偏低带来的"才 40% 匹配？"误解。无有效 topSimilarity 时回退 null。
    const semanticPercentOf = (score: number): string | null => {
      if (
        semanticTopSimilarity &&
        semanticTopSimilarity > 0 &&
        score <= semanticTopSimilarity
      ) {
        return t("searchMatchSemanticPercent", {
          value: Math.max(1, Math.round((score / semanticTopSimilarity) * 100)),
        });
      }
      return null;
    };
    if (match.kind === "color") {
      return t("searchMatchColor", { value: Math.round(match.score * 100) });
    }
    if (match.kind === "semantic") {
      return semanticPercentOf(match.score) ?? t("searchMatchSemantic");
    }
    if (match.kind === "hybrid") {
      const semantic = match.evidence.includes("semantic");
      if (match.evidence.includes("tag")) {
        if (match.tagOrigin === "auto") {
          return t(
            semantic ? "searchMatchAutoTagHybrid" : "searchMatchAutoTag"
          );
        }
        return t(semantic ? "searchMatchHybrid" : "searchMatchExactTag");
      }
      return (
        (match.score === undefined ? null : semanticPercentOf(match.score)) ??
        t("searchMatchSemantic")
      );
    }
    if (match.kind === "tagFilter") {
      return match.origin === "auto"
        ? t("searchMatchAutoTag")
        : t("searchMatchExactTag");
    }
    if (match.kind === "image") {
      return t("searchMatchSimilarity", {
        value: Math.round(match.score * 100),
      });
    }
    if (match.source === "person") {
      return t("searchMatchExactPerson");
    }
    if (match.source === "tag") {
      return t("searchMatchExactTag");
    }
    return t("searchMatchExactFilename");
  }, [match, semanticTopSimilarity, t]);
  const tagMatch =
    match?.kind === "hybrid" && match.evidence.includes("tag")
      ? match
      : undefined;
  const metadataSources = match?.metadataSources ?? [];
  const matchDetails = [
    ...(tagMatch?.exactTags?.map((tag) =>
      t("searchMatchNamedTag", {
        name: tag.name,
        source: t(
          tag.origin === "auto" && !tag.userConfirmed
            ? "searchMatchAutoTag"
            : "searchMatchExactTag"
        ),
      })
    ) ??
      tagMatch?.tagNames ??
      []),
    ...(tagMatch?.score !== undefined &&
    semanticTopSimilarity &&
    semanticTopSimilarity > 0 &&
    tagMatch.score <= semanticTopSimilarity
      ? [
          t("searchMatchRelative", {
            value: Math.max(
              1,
              Math.round((tagMatch.score / semanticTopSimilarity) * 100)
            ),
          }),
        ]
      : []),
    ...metadataSources.map((source) =>
      t(
        source === "person"
          ? "searchMatchExactPerson"
          : "searchMatchExactFilename"
      )
    ),
  ];
  const matchBadgeClass =
    "absolute top-2 left-2 max-w-[calc(100%-2.5rem)] break-words rounded-[4px] bg-primary/80 px-1.5 py-0.5 font-medium text-[10px] text-white backdrop-blur-sm";

  // ── 事件处理 ──────────────────────────────────────────────────────
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelPendingClick = useCallback(() => {
    if (clickTimerRef.current !== null) {
      clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
  }, []);

  useEffect(() => cancelPendingClick, [cancelPendingClick]);

  const handleDragStart = useCallback(
    (e: React.DragEvent) => {
      // Ctrl+drag → native file drag to desktop
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        window.electronAPI?.startDrag?.(path);
        return;
      }
      const ids = getDragIds?.(id) ?? [id];
      e.dataTransfer.setData("application/x-photo-ids", JSON.stringify(ids));
      e.dataTransfer.effectAllowed = "move";

      // Custom drag ghost with count badge
      if (ids.length > 1) {
        const ghost = document.createElement("div");
        ghost.style.cssText =
          "position:fixed;top:-200px;left:-200px;display:flex;align-items:center;gap:6px;padding:6px 10px;background:rgba(30,30,34,0.92);border-radius:8px;border:1px solid rgba(255,255,255,0.1);backdrop-filter:blur(4px);color:#f7f8f8;font-size:12px;font-weight:510;white-space:nowrap;";
        ghost.textContent = t("photoCountLabel", { count: ids.length });
        document.body.appendChild(ghost);
        e.dataTransfer.setDragImage(ghost, 0, 0);
        requestAnimationFrame(() => document.body.removeChild(ghost));
      }
    },
    [id, path, getDragIds, t]
  );

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      cancelPendingClick();
      if (e.detail > 1) {
        return;
      }
      clickTimerRef.current = setTimeout(() => {
        clickTimerRef.current = null;
        onClick(id, e);
      }, SINGLE_CLICK_DELAY_MS);
    },
    [cancelPendingClick, id, onClick]
  );

  const handleDoubleClick = useCallback(() => {
    cancelPendingClick();
    onDoubleClick(id);
  }, [cancelPendingClick, id, onDoubleClick]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        onDoubleClick(id);
      } else if (e.key === " ") {
        if (e.target !== e.currentTarget) {
          e.stopPropagation();
        } else if (
          !isSelected ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          e.shiftKey
        ) {
          e.preventDefault();
          onClick(id, e as unknown as React.MouseEvent);
        }
      }
    },
    [id, isSelected, onClick, onDoubleClick]
  );

  const handleImageError = useCallback(() => {
    recordGalleryMediaStat("photoCardImageError");
    if (!isVideo) {
      setImgError(true);
    }
  }, [isVideo]);

  // Clamp extreme aspect ratios for visual consistency
  const rawAspect = width && height ? width / height : 4 / 3;
  const aspectRatio = Math.max(0.6, Math.min(rawAspect, 3.0));
  let cardStateClass =
    "hover:-translate-y-0.5 hover:shadow-lg hover:ring-1 hover:ring-foreground/10 hover:brightness-110";
  if (deleting) {
    cardStateClass = "scale-95 opacity-0 duration-180";
  } else if (isSelected) {
    cardStateClass = selectionInset
      ? "ring-2 ring-primary ring-inset"
      : "ring-2 ring-primary ring-offset-1 ring-offset-background";
  }

  const recentlyViewedBadge = recentlyViewed ? <RecentlyViewedBadge /> : null;

  const recentlyViewedClass = isRecentlyViewedPulseActive
    ? "photo-card-recently-viewed-pulse"
    : "";
  const hoverOverlayBottomClass = recentlyViewed ? "bottom-6" : "bottom-0";
  const hoverGradientHeightClass = recentlyViewed ? "h-20" : "h-16";

  if (!renderImage) {
    return (
      <div
        aria-hidden="true"
        className={`relative w-full overflow-hidden rounded-[8px] bg-muted ${recentlyViewedClass}`}
        data-photo-id={id}
        data-photo-path={path}
        data-recently-viewed={recentlyViewed ? "true" : undefined}
        style={{
          aspectRatio,
          ...(bgColor ? { backgroundColor: bgColor } : {}),
        }}
      >
        {recentlyViewedBadge}
      </div>
    );
  }

  // ── 错误状态 ──────────────────────────────────────────────────────
  if (imgError) {
    return (
      <div
        aria-selected={isSelected}
        className={`group relative flex w-full flex-col items-center justify-center gap-2 overflow-hidden rounded-[8px] bg-muted ${recentlyViewedClass}`}
        data-photo-id={id}
        data-photo-path={path}
        data-recently-viewed={recentlyViewed ? "true" : undefined}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
        role="option"
        style={{ aspectRatio }}
        tabIndex={-1}
      >
        <svg
          aria-hidden="true"
          fill="none"
          height="32"
          stroke="#6b6b75"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.5"
          viewBox="0 0 24 24"
          width="32"
        >
          <rect height="18" rx="2" ry="2" width="18" x="3" y="3" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <polyline points="21 15 16 10 5 21" />
        </svg>
        <span className="max-w-full truncate px-2 text-[10px] text-muted-foreground/70">
          {filename}
        </span>
        {!sourceUnavailable && (
          <button
            className="rounded-[4px] bg-primary/10 px-2 py-0.5 text-[10px] text-primary hover:bg-primary/20"
            onClick={(e) => {
              e.stopPropagation();
              setImgError(false);
              setRetryCount((c) => c + 1);
            }}
            type="button"
          >
            {t("retry")}
          </button>
        )}
        {recentlyViewedBadge}
        {((sourceStatus && sourceStatus !== "available") ||
          (refreshStatus && refreshStatus !== "ready")) && (
          <LibraryPhotoStatusBadge
            refreshStatus={refreshStatus}
            sourceStatus={sourceStatus}
          />
        )}
      </div>
    );
  }

  const favoriteStarVisible = Boolean(onToggleFavorite && isFavorite);
  const gifBadgePosition =
    searchMatchLabel || favoriteStarVisible
      ? "left-1/2 -translate-x-1/2"
      : "left-2 group-hover:left-1/2 group-hover:-translate-x-1/2 group-focus-within:left-1/2 group-focus-within:-translate-x-1/2";
  const videoLabelBottom =
    recentlyViewed || sourceUnavailable || refreshStatus === "failed"
      ? "bottom-7"
      : "bottom-2";

  // ── 正常渲染 ──────────────────────────────────────────────────────
  return (
    <div
      aria-selected={isSelected}
      className={`group relative w-full cursor-pointer overflow-hidden rounded-[8px] bg-muted transition-[transform,opacity,box-shadow] duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${cardStateClass} ${recentlyViewedClass}
      `}
      data-animation-frames={animationFrameCount ?? undefined}
      data-browse-source={browsePhotoKey({
        id,
        path,
        thumbnailVersion,
        thumbnailPath,
        sourceStatus,
        width,
        height,
      })}
      data-media-type={mediaType}
      data-photo-id={id}
      data-photo-path={path}
      data-recently-viewed={recentlyViewed ? "true" : undefined}
      draggable={!disableDrag}
      onClick={handleClick}
      onContextMenu={undefined}
      onDoubleClick={handleDoubleClick}
      onDragStart={
        disableDrag
          ? undefined
          : (event) => {
              gifHover.stop();
              handleDragStart(event);
            }
      }
      onKeyDown={handleKeyDown}
      onPointerCancel={animatedGif ? gifHover.stop : undefined}
      onPointerDown={animatedGif ? gifHover.stop : undefined}
      onPointerEnter={
        animatedGif
          ? (event) => {
              if (event.buttons === 0) {
                gifHover.start(event.pointerType);
              }
            }
          : undefined
      }
      onPointerLeave={animatedGif ? gifHover.stop : undefined}
      onPointerUp={
        animatedGif
          ? (event) => {
              if (event.button === 0 && event.buttons === 0) {
                gifHover.start(event.pointerType);
              }
            }
          : undefined
      }
      ref={gallery.ref}
      role="option"
      style={{
        aspectRatio,
        ...(bgColor ? { backgroundColor: bgColor } : {}),
      }}
      tabIndex={-1}
    >
      <PhotoCardImage
        draggable={disableDrag ? false : undefined}
        filename={filename}
        hasThumbnail={hasThumbnail}
        height={height}
        hiddenByAnimation={gifHover.ready}
        key={isVideo ? `${id}:${url}` : id}
        loading={loading}
        onDisplayed={managed ? () => gallery.onDisplayed(url) : undefined}
        onError={handleImageError}
        preserveLoaded={managed}
        renderImage={renderImage}
        srcSet={srcSet}
        url={url}
        width={width}
      />

      {isVideo && (
        <span
          className={`pointer-events-none absolute right-2 rounded bg-black/70 px-1.5 py-0.5 text-white text-xs tabular-nums ${videoLabelBottom}`}
        >
          {durationMs == null
            ? t("video.video")
            : formatVideoDuration(durationMs)}
        </span>
      )}
      {gifHover.src && (
        <img
          alt=""
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 size-full object-cover ${gifHover.ready ? "" : "opacity-0"}`}
          decoding="async"
          draggable={false}
          height={height}
          onError={gifHover.onError}
          onLoad={gifHover.onLoad}
          src={gifHover.src}
          width={width}
        />
      )}
      {animatedGif && (
        <span
          aria-label={t("animatedGif")}
          className={`pointer-events-none absolute top-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white ${gifBadgePosition}`}
          role="img"
        >
          GIF
          {animationDurationMs && (imageWidth ?? 0) >= 160
            ? ` · ${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(animationDurationMs / 1000)}s`
            : ""}
        </span>
      )}

      {[...(faceOverlay ? [faceOverlay] : []), ...(faceOverlays ?? [])].map(
        (overlay) => (
          <FaceOverlayBox
            containerAspect={aspectRatio}
            faceOverlay={overlay}
            faceOverlaysVisible={faceOverlaysVisible}
            key={`${overlay.x}-${overlay.y}-${overlay.width}-${overlay.height}-${overlay.label ?? ""}`}
            photoHeight={height}
            photoWidth={width}
          />
        )
      )}

      {/* Hover overlay */}
      <div className="absolute inset-0 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
        <div
          className={`absolute inset-x-0 bottom-0 ${hoverGradientHeightClass} bg-gradient-to-t from-black/70 via-black/30 to-transparent`}
        />
        <div
          className={`absolute inset-x-0 ${hoverOverlayBottomClass} px-2.5 pb-2`}
        >
          <p className="truncate font-medium text-[#f7f8f8] text-[11px] leading-tight">
            <HighlightText query={searchQuery} text={filename} />
          </p>
          {width > 0 && height > 0 && (
            <p className="mt-0.5 text-[10px] text-muted-foreground">
              {width} × {height}
            </p>
          )}
        </div>
      </div>

      {recentlyViewedBadge}
      {((sourceStatus && sourceStatus !== "available") ||
        (refreshStatus && refreshStatus !== "ready")) && (
        <LibraryPhotoStatusBadge
          refreshStatus={refreshStatus}
          sourceStatus={sourceStatus}
        />
      )}

      {onNameFace &&
        faceOverlaysVisible &&
        (faceOverlays?.length ?? 0) + (faceOverlay ? 1 : 0) === 1 && (
          <button
            className="absolute top-2 right-2 rounded-[4px] bg-black/65 px-2 py-1 text-[10px] text-white opacity-0 transition-opacity hover:bg-primary focus-visible:opacity-100 group-hover:opacity-100"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onNameFace(id);
            }}
            type="button"
          >
            {t("reassignFace")}
          </button>
        )}

      {/* Favorite star */}
      {onToggleFavorite && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              aria-label={isFavorite ? t("unfavorite") : t("favorite")}
              aria-pressed={isFavorite}
              className={`absolute top-2 left-2 flex h-5 w-5 items-center justify-center rounded-full transition-opacity ${
                isFavorite
                  ? "opacity-100"
                  : "hover:!opacity-100 opacity-0 focus-visible:opacity-100 group-hover:opacity-70"
              }`}
              onClick={(e) => {
                e.stopPropagation();
                animateFavoriteIcon(e.currentTarget);
                onToggleFavorite(id);
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              type="button"
            >
              <svg
                aria-hidden="true"
                className={`h-4 w-4 drop-shadow-sm ${isFavorite ? "fill-yellow-400 text-yellow-400" : "fill-transparent text-white"}`}
                data-favorite-icon=""
                fill="currentFill"
                stroke="currentColor"
                strokeWidth="2"
                viewBox="0 0 24 24"
              >
                <path
                  d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </TooltipTrigger>
          <TooltipContent>
            {isFavorite ? t("unfavorite") : t("favorite")}
          </TooltipContent>
        </Tooltip>
      )}

      {searchMatchLabel &&
        (matchDetails.length ? (
          <Tooltip>
            <TooltipTrigger asChild>
              {/* biome-ignore lint/a11y/noNoninteractiveTabindex: allow keyboard users to inspect match details. */}
              <span className={matchBadgeClass} tabIndex={0}>
                {searchMatchLabel}
              </span>
            </TooltipTrigger>
            <TooltipContent className="max-w-[min(20rem,calc(100dvw-2rem))] break-words">
              {[...new Set(matchDetails)].map((detail) => (
                <div key={detail}>{detail}</div>
              ))}
            </TooltipContent>
          </Tooltip>
        ) : (
          <span className={matchBadgeClass}>{searchMatchLabel}</span>
        ))}

      {/* Selection indicator */}
      {isSelected && (
        <div className="absolute top-2 right-2 flex h-5 w-5 items-center justify-center rounded-full bg-primary ring-1 ring-primary-foreground/20">
          <svg
            aria-hidden="true"
            fill="none"
            height="12"
            viewBox="0 0 12 12"
            width="12"
          >
            <path
              d="M2.5 6L5 8.5L9.5 3.5"
              stroke="white"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
            />
          </svg>
        </div>
      )}
    </div>
  );
});
