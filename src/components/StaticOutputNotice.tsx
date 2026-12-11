import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { photoOperationActions } from "@/actions/photo-operations";
import type { PhotoActionScope } from "@/utils/media-capabilities";

export function useOutputScope(ids?: number[], scope?: PhotoActionScope) {
  const [loaded, setLoaded] = useState<{
    ids: number[];
    scope: PhotoActionScope;
  }>();
  const known =
    scope?.imageIds === ids ||
    (ids &&
      scope &&
      ids.length === scope.imageIds.length &&
      ids.every((id, index) => scope.imageIds[index] === id))
      ? scope
      : undefined;
  useEffect(() => {
    if (known || !ids?.length) {
      return;
    }
    let current = true;
    photoOperationActions
      .getActionScope(ids)
      .then((result) => {
        if (current) {
          setLoaded({ ids, scope: result });
        }
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [ids, known]);
  return known ?? (ids === loaded?.ids ? loaded?.scope : undefined);
}

export function StaticOutputNotice({
  ids,
  scope,
}: {
  ids?: number[];
  scope?: PhotoActionScope;
}) {
  const { t } = useTranslation();
  const info = useOutputScope(ids, scope);
  if (!(info && (info.animatedGifCount || info.unknownGifCount))) {
    return null;
  }
  return (
    <div
      className="min-w-0 text-muted-foreground text-xs [overflow-wrap:anywhere]"
      role="status"
    >
      {info.animatedGifCount > 0 && (
        <p>{t("gifStaticConversion", { count: info.animatedGifCount })}</p>
      )}
      {info.unknownGifCount > 0 && (
        <p>{t("gifUnknownConversion", { count: info.unknownGifCount })}</p>
      )}
    </div>
  );
}
