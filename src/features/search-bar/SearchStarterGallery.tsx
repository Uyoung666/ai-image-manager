import { Images } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { photoListingActions } from "@/actions/photo-listing";
import type { SearchSuggestion } from "@/components/search-bar-utils";
import { canHoverGif, useGifHover } from "@/hooks/use-gif-hover";
import { useGalleryThumbnail } from "@/hooks/useGalleryThumbnail";
import type { Photo } from "@/types/photo";
import { toOriginalMediaUrl } from "@/utils/local-media-url";
import { SearchTextButton } from "./SearchTextButton";
import "./search-starter-gallery.css";

function sourceLabel(example: SearchSuggestion): string {
  if (example.kind === "month") {
    return "searchStarterUi.month";
  }
  if (example.kind === "tag") {
    return "searchStarterUi.byTag";
  }
  return `searchStarterUi.source.${example.source ?? "library"}`;
}

function ManagedCover({
  hiddenByAnimation,
  id,
  version,
  onFailure,
  onReady,
}: {
  hiddenByAnimation: boolean;
  id: number;
  version?: string;
  onFailure: () => void;
  onReady: () => void;
}) {
  const image = useGalleryThumbnail({
    id,
    version: `${version ?? "search-starter"}:${id}`,
    width: 144,
    height: 160,
    enabled: true,
    priority: 0,
    visible: true,
    idle: false,
  });
  useEffect(() => {
    if (image.failed) {
      onFailure();
    }
  }, [image.failed, onFailure]);
  return (
    <div
      className={`absolute inset-0 ${hiddenByAnimation ? "opacity-0" : ""}`}
      ref={image.ref}
    >
      {image.url && (
        // biome-ignore lint/a11y/noNoninteractiveElementInteractions: image events acknowledge loading and try the next verified cover.
        <img
          alt=""
          className="h-full w-full object-cover"
          decoding="async"
          draggable={false}
          height={160}
          onError={onFailure}
          onLoad={() => {
            image.onDisplayed(image.url);
            onReady();
          }}
          src={image.url}
          width={144}
        />
      )}
    </div>
  );
}

function StarterCard({
  example,
  index,
  active,
  photos,
  onHighlight,
  onSelect,
}: {
  example: SearchSuggestion;
  index: number;
  active: boolean;
  photos?: Map<number, Photo>;
  onHighlight: (index: number) => void;
  onSelect: (suggestion: SearchSuggestion) => void;
}) {
  const { t } = useTranslation();
  const gifLabelId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [displayedId, setDisplayedId] = useState<number>();
  const [failedGifUrl, setFailedGifUrl] = useState("");
  const id = example.previewPhotoIds?.[attempt];
  const photo =
    visible && id !== undefined && id === displayedId
      ? photos?.get(id)
      : undefined;
  const animatedGif = (photo?.animationFrameCount ?? 0) > 1;
  const gifUrl =
    photo && canHoverGif(photo)
      ? toOriginalMediaUrl(
          photo.path,
          photo.thumbnailVersion ?? example.previewVersion
        )
      : "";
  const gifHover = useGifHover(gifUrl, Boolean(gifUrl), true);
  const failed = useCallback(
    () => setAttempt((value) => (value === attempt ? value + 1 : value)),
    [attempt]
  );
  const ready = useCallback(() => setDisplayedId(id), [id]);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      setVisible(entry.isIntersecting);
      if (!entry.isIntersecting) {
        setDisplayedId(undefined);
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <SearchTextButton
      aria-describedby={animatedGif ? gifLabelId : undefined}
      aria-label={example.text}
      aria-selected={active}
      className="search-starter-card"
      data-active={active}
      data-suggestion-index={index}
      id={`search-suggestion-${index}`}
      onClick={() => {
        gifHover.stop();
        onSelect(example);
      }}
      onFocus={() => onHighlight(index)}
      onMouseDown={(event) => event.preventDefault()}
      onPointerCancel={gifHover.stop}
      onPointerDown={gifHover.stop}
      onPointerLeave={(event) => {
        gifHover.stop();
        setFailedGifUrl("");
        if (active && event.currentTarget !== document.activeElement) {
          onHighlight(-1);
        }
      }}
      onPointerMove={(event) => {
        onHighlight(index);
        // Layout changes can put a card under a stationary pointer.
        if (
          event.buttons === 0 &&
          (event.movementX !== 0 || event.movementY !== 0) &&
          failedGifUrl !== gifUrl
        ) {
          gifHover.start(event.pointerType);
        }
      }}
      role="option"
      tabIndex={-1}
      tooltipText={example.text}
      type="button"
    >
      <div aria-hidden="true" className="search-starter-cover" ref={ref}>
        <Images
          className={`h-7 w-7 text-primary/40 ${gifHover.ready ? "invisible" : ""}`}
        />
        {visible && id !== undefined && (
          <ManagedCover
            hiddenByAnimation={gifHover.ready}
            id={id}
            key={id}
            onFailure={failed}
            onReady={ready}
            version={example.previewVersion}
          />
        )}
        {gifHover.src && (
          // biome-ignore lint/a11y/noNoninteractiveElementInteractions: image events handle GIF loading and fallback.
          <img
            alt=""
            className={`pointer-events-none absolute inset-0 size-full object-cover ${gifHover.ready ? "" : "opacity-0"}`}
            decoding="async"
            draggable={false}
            height={160}
            onError={() => {
              if (gifHover.onError()) {
                setFailedGifUrl(gifUrl);
              }
            }}
            onLoad={gifHover.onLoad}
            src={gifHover.src}
            width={144}
          />
        )}
      </div>
      {animatedGif && (
        <span className="pointer-events-none absolute top-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white">
          <span aria-hidden="true">GIF</span>
          <span className="sr-only" id={gifLabelId}>
            {t("animatedGif")}
          </span>
        </span>
      )}
      <span className="search-starter-caption">
        <span className="search-starter-card-title" data-search-tooltip-text>
          {example.text}
        </span>
        <span className="search-starter-card-source">
          {t(sourceLabel(example))}
        </span>
      </span>
    </SearchTextButton>
  );
}

export function SearchStarterGallery({
  examples,
  loading,
  refreshCount = 0,
  status,
  suggestionIndex,
  onSelect,
  onHighlight,
}: {
  examples: SearchSuggestion[];
  loading: boolean;
  refreshCount?: number;
  status: string;
  suggestionIndex: number;
  onSelect: (suggestion: SearchSuggestion) => void;
  onHighlight: (index: number) => void;
}) {
  const batch = useMemo(
    () => ({
      ids: [...new Set(examples.flatMap((item) => item.previewPhotoIds ?? []))],
      refreshCount,
    }),
    [examples, refreshCount]
  );
  const [metadata, setMetadata] = useState<{
    batch: typeof batch;
    photos: Map<number, Photo>;
  }>();
  useEffect(() => {
    if (!batch.ids.length) {
      return;
    }
    let current = true;
    photoListingActions.byIds(batch.ids).then(
      (photos) => {
        if (current) {
          setMetadata({
            batch,
            photos: new Map(photos.map((photo) => [photo.id, photo])),
          });
        }
      },
      () => undefined
    );
    return () => {
      current = false;
    };
  }, [batch]);
  return (
    <div className="search-starter-gallery-container">
      <div
        aria-busy={loading}
        className="search-starter-gallery"
        data-starter-grid
        data-starter-state={loading ? "loading" : status}
      >
        {examples.map((example, index) => (
          <StarterCard
            active={index === suggestionIndex}
            example={example}
            index={index}
            key={JSON.stringify([
              example.key ?? example.text,
              example.previewVersion,
              example.previewPhotoIds,
            ])}
            onHighlight={onHighlight}
            onSelect={onSelect}
            photos={metadata?.batch === batch ? metadata.photos : undefined}
          />
        ))}
        {examples.length === 0 &&
          loading &&
          [0, 1, 2, 3].map((slot) => (
            <div
              aria-hidden="true"
              className="search-starter-card search-starter-skeleton motion-safe:animate-pulse"
              key={slot}
            />
          ))}
      </div>
    </div>
  );
}
