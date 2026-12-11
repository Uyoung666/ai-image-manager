import { Play } from "lucide-react";
import { useGalleryThumbnail } from "@/hooks/useGalleryThumbnail";
import type { MediaType } from "@/types/media";
import {
  toGalleryThumbnailUrl,
  toLocalMediaUrl,
  toOriginalMediaUrl,
  toVideoCoverUrl,
} from "@/utils/local-media-url";

export function GalleryLightboxThumbnail({
  photo,
}: {
  photo: {
    id: number;
    mediaType?: MediaType;
    width: number;
    height: number;
    path: string;
    thumbnailPath?: string | null;
    thumbnailVersion?: string;
  };
}) {
  const isVideo = photo.mediaType === "video";
  const managed = !isVideo && Boolean(toGalleryThumbnailUrl(photo.id, 256));
  const image = useGalleryThumbnail({
    id: photo.id,
    version: `${photo.thumbnailPath ?? photo.path}:${photo.width}:${photo.height}:0`,
    sourceVersion: photo.thumbnailVersion,
    width: 96,
    height: 72,
    enabled: managed,
    priority: 1,
  });
  let fallback = toOriginalMediaUrl(photo.path);
  if (isVideo) {
    fallback = toVideoCoverUrl(photo.id, photo.thumbnailPath);
  } else if (photo.thumbnailPath) {
    fallback = toLocalMediaUrl(photo.thumbnailPath);
  }
  const src = managed ? image.url : fallback;
  return (
    <div className="h-full w-full bg-white/5" ref={image.ref}>
      {src && (
        // biome-ignore lint/a11y/noNoninteractiveElementInteractions: load acknowledgement releases the shared native image request slot.
        <img
          alt=""
          className="h-full w-full object-cover"
          decoding="async"
          draggable={false}
          height={photo.height || undefined}
          key={src}
          onError={(event) => {
            if (isVideo) {
              event.currentTarget.hidden = true;
            }
          }}
          onLoad={managed ? () => image.onDisplayed(src) : undefined}
          src={src}
          width={photo.width || undefined}
        />
      )}
      {isVideo && (
        <span className="pointer-events-none absolute top-1 left-1 rounded bg-black/70 p-0.5 text-white">
          <Play aria-hidden className="size-3" fill="currentColor" />
        </span>
      )}
    </div>
  );
}
