import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import type { MediaFacts } from "@/utils/media-capabilities";
import { countMedia, deleteTarget } from "@/utils/media-labels";

interface ConfirmDeleteDialogProps {
  ids: number[];
  items: readonly (MediaFacts & { id: number })[];
  onCancel: () => void;
  onConfirm: () => void;
  open: boolean;
  sequenceGroup?: boolean;
}

/**
 * 删除媒体确认对话框 — 软删除（移到应用内“最近删除”）。
 * 永久删除请使用直接调用 ConfirmDialog。
 */
export function ConfirmDeleteDialog({
  ids,
  items,
  onCancel,
  onConfirm,
  open,
  sequenceGroup = false,
}: ConfirmDeleteDialogProps) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      confirmText={t("confirmDeleteAction")}
      description={
        sequenceGroup
          ? t("confirmDeleteSequenceGroupDescription", { count: ids.length })
          : t("confirmDeleteDescription", {
              target: deleteTarget(t, countMedia(items, ids)),
            })
      }
      destructive
      onCancel={onCancel}
      onConfirm={onConfirm}
      open={open}
      title={t("confirmDeleteTitle")}
    />
  );
}
