import type { TFunction } from "i18next";
import { classifyMedia, type MediaFacts } from "./media-capabilities";

type MediaItem = MediaFacts & { id: number };

export function detailLabel(item: MediaFacts) {
  const kind = classifyMedia(item);
  if (kind === "video") {
    return "mediaText.videoDetail";
  }
  return kind === "still" ? "photoDetail" : "mediaText.gifDetail";
}

export function navigationLabel(
  t: TFunction,
  item: MediaFacts,
  direction: "previous" | "next"
) {
  if (classifyMedia(item) === "still") {
    return t(direction === "previous" ? "previousPhoto" : "nextPhoto");
  }
  return `${t(direction)} (${direction === "previous" ? "↑" : "↓"})`;
}

export function countMedia(items: readonly MediaItem[], ids: Iterable<number>) {
  const remaining = new Set(ids);
  const total = remaining.size;
  let videos = 0;
  let gifs = 0;
  for (const item of items) {
    if (!remaining.size) {
      break;
    }
    if (remaining.delete(item.id)) {
      const kind = classifyMedia(item);
      if (kind === "video") {
        videos++;
      } else if (kind !== "still") {
        gifs++;
      }
    }
  }
  return { total, videos, gifs, unknown: remaining.size };
}

type Counts = ReturnType<typeof countMedia>;

export function mediaCount(t: TFunction, counts: Counts, breakdown = false) {
  const { total, videos, gifs, unknown } = counts;
  if (unknown || !total) {
    return t("mediaText.items", { count: total });
  }
  const photos = total - videos - gifs;
  const parts = [
    photos && t("mediaText.photos", { count: photos }),
    videos && t("mediaText.videos", { count: videos }),
    gifs && t("mediaText.gifs", { count: gifs }),
  ].filter(Boolean);
  if (parts.length === 1 || breakdown) {
    return parts.join(t("mediaText.separator"));
  }
  return t("mediaText.items", { count: total });
}

export function deleteTarget(t: TFunction, counts: Counts) {
  if (counts.total === 1 && !counts.unknown) {
    if (counts.videos) {
      return t("mediaText.thisVideo");
    }
    return t(counts.gifs ? "mediaText.thisGif" : "confirmDeleteTargetPhoto");
  }
  const target = mediaCount(t, counts);
  const breakdown = mediaCount(t, counts, true);
  return target === breakdown
    ? target
    : t("mediaText.mixed", { target, breakdown });
}

export function imageSelection(
  t: TFunction,
  count: number,
  videos: number,
  gifs = 0
) {
  if (!gifs) {
    return t("video.photoSelection", { count, videos });
  }
  return t("mediaText.processing", {
    target: mediaCount(t, { total: count, videos: 0, gifs, unknown: 0 }, true),
    skipped: t("mediaText.videos", { count: videos }),
  });
}
