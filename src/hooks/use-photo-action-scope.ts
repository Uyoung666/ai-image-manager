import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { photoOperationActions } from "@/actions/photo-operations";

import { imageSelection } from "@/utils/media-labels";

function useActionScope(ids: number[]) {
  return useQuery({
    enabled: ids.length > 0,
    queryKey: ["photos", "action-scope", ids],
    queryFn: () => photoOperationActions.getActionScope(ids),
  }).data;
}

export function useDeleteMedia(ids: number[]) {
  const scope = useActionScope(ids);
  return useMemo(() => {
    // Windowed galleries may have evicted the file metadata for selected IDs.
    if (!scope || scope.selectedCount !== ids.length) {
      return [];
    }
    const images = new Set(scope.imageIds);
    const stills = new Set(scope.cullIds);
    return ids.map((id) => ({
      id,
      mediaType: images.has(id) ? ("image" as const) : ("video" as const),
      format: images.has(id) && !stills.has(id) ? "gif" : undefined,
    }));
  }, [ids, scope]);
}

export function usePhotoActionScope(selectedIds: ReadonlySet<number>) {
  const { t } = useTranslation();
  const ids = useMemo(() => [...selectedIds], [selectedIds]);
  const scope = useActionScope(ids);
  const runPhotoAction = useCallback(
    (
      action: (ids: number[]) => void,
      kind: "imageIds" | "cullIds" = "imageIds"
    ) => {
      if (!scope?.[kind].length) {
        return;
      }
      const targets = scope[kind];
      if (kind === "cullIds" && (scope.videoCount || scope.gifCount)) {
        toast.info(
          [
            t("cullMixedSelection", {
              total: scope.selectedCount,
              count: targets.length,
            }),
            scope.gifCount ? t("skipGifCount", { count: scope.gifCount }) : "",
            scope.videoCount
              ? t("skipVideoCount", { count: scope.videoCount })
              : "",
          ]
            .filter(Boolean)
            .join(" ")
        );
      } else if (scope.videoCount) {
        toast.info(
          imageSelection(t, targets.length, scope.videoCount, scope.gifCount)
        );
      }
      action(targets);
    },
    [scope, t]
  );
  return { scope, runPhotoAction };
}
