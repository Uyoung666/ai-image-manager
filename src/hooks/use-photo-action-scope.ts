import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { photoOperationActions } from "@/actions/photo-operations";

export function usePhotoActionScope(selectedIds: ReadonlySet<number>) {
  const { t } = useTranslation();
  const ids = useMemo(() => [...selectedIds], [selectedIds]);
  const { data: scope } = useQuery({
    enabled: ids.length > 0,
    queryKey: ["photos", "action-scope", ids],
    queryFn: () => photoOperationActions.getActionScope(ids),
  });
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
          t("video.photoSelection", {
            count: targets.length,
            videos: scope.videoCount,
          })
        );
      }
      action(targets);
    },
    [scope, t]
  );
  return { scope, runPhotoAction };
}
