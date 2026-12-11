import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  readExportPreferences,
  saveExportPreferences,
} from "@/actions/export-preferences";
import { photoExportActions } from "@/actions/photo-export";
import {
  PhotoDeliveryOptions,
  PhotoDeliverySummary,
} from "@/components/PhotoDeliveryOptions";
import { AnimatedActionButton } from "@/components/ui/animated-action-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { PHOTO_ACTION_IMAGE_REQUIRED } from "@/types/media";
import { DEFAULT_DELIVERY_DISCLOSURE } from "@/types/photo-delivery";
import { getDateLocale } from "@/utils/date-locale";
import type { PhotoActionScope } from "@/utils/media-capabilities";
import { mediaCount } from "@/utils/media-labels";
import { StaticOutputNotice, useOutputScope } from "./StaticOutputNotice";

interface ExportDialogProps {
  onClose: () => void;
  open: boolean;
  photoIds: number[];
  scope?: PhotoActionScope;
}

export function ExportDialog({
  open,
  onClose,
  photoIds,
  scope,
}: ExportDialogProps) {
  const { t, i18n } = useTranslation();
  const output = useOutputScope(open ? photoIds : undefined, scope);
  const [format, setFormat] = useState<"original" | "compressed">("original");
  const [quality, setQuality] = useState(85);
  const [maxWidth, setMaxWidth] = useState(1920);
  const [keepSize, setKeepSize] = useState(false);
  const [applyWatermark, setApplyWatermark] = useState(false);
  const [watermarkLoading, setWatermarkLoading] = useState(false);
  const [watermarkLoadFailed, setWatermarkLoadFailed] = useState(false);
  const [disclosure, setDisclosure] = useState(DEFAULT_DELIVERY_DISCLOSURE);
  const [openAfterExport, setOpenAfterExport] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<{
    path?: string;
    filename?: string;
    photoCount?: number;
    sizeMB?: number;
    error?: string;
  } | null>(null);

  useEffect(() => {
    if (open) {
      const preferences = readExportPreferences();
      setFormat(preferences.format);
      setQuality(preferences.quality);
      setMaxWidth(preferences.maxWidth);
      setKeepSize(false);
      setApplyWatermark(false);
      setDisclosure(DEFAULT_DELIVERY_DISCLOSURE);
      setOpenAfterExport(preferences.openAfterExport);
      setResult(null);
      setExporting(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    let active = true;
    setWatermarkLoading(true);
    setWatermarkLoadFailed(false);
    photoExportActions
      .getWatermarkSettings()
      .then((settings) => {
        if (active) {
          setApplyWatermark(settings?.enabled === true);
        }
      })
      .catch(() => {
        if (active) {
          setWatermarkLoadFailed(true);
        }
      })
      .finally(() => {
        if (active) {
          setWatermarkLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [open]);

  async function openFolder(path: string) {
    try {
      await photoExportActions.openFolder(path);
    } catch {
      toast.error(t("exportOpenFolderFailed"));
    }
  }

  async function handleExport() {
    setExporting(true);
    try {
      const defaultName = `gallery-${new Date().toISOString().slice(0, 10)}.zip`;
      const dialogResult = await photoExportActions.choosePath({
        defaultName,
        title: t("exportGalleryTitle"),
      });
      const savePath = dialogResult?.path;
      if (!savePath) {
        setExporting(false);
        return;
      }
      const jpeg = format === "compressed";
      const requestedWidth = keepSize ? null : maxWidth;
      const data = await photoExportActions.export({
        ids: photoIds,
        format,
        maxWidth: jpeg ? requestedWidth : undefined,
        quality: jpeg ? quality : undefined,
        applyWatermark: jpeg && applyWatermark,
        disclosure,
        outputPath: savePath,
        locale: getDateLocale(i18n.language),
      });
      if (data.success) {
        saveExportPreferences({ format, quality, maxWidth, openAfterExport });
        setResult({
          path: data.path,
          filename: data.filename,
          photoCount: data.photoCount,
          sizeMB: data.sizeMB,
        });
        if (openAfterExport) {
          await openFolder(data.path);
        }
      } else {
        setResult({
          error:
            data.error === PHOTO_ACTION_IMAGE_REQUIRED
              ? t("video.onlyImages")
              : data.error || t("exportFailed"),
        });
      }
    } catch {
      setResult({ error: t("exportException") });
    }
    setExporting(false);
  }

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!(next || exporting)) {
          onClose();
        }
      }}
      open={open}
    >
      <DialogContent
        className="max-h-[calc(100dvh-1rem)] overflow-y-auto overflow-x-hidden overscroll-contain"
        onEscapeKeyDown={(e) => {
          e.stopPropagation();
          if (exporting) {
            e.preventDefault();
          }
        }}
        onPointerDownOutside={(e) => {
          if (exporting) {
            e.preventDefault();
          }
        }}
        showCloseButton={!exporting}
        size="lg"
      >
        <DialogHeader>
          <DialogTitle>
            {t("mediaText.exportTarget", {
              target: mediaCount(
                t,
                {
                  total: photoIds.length,
                  gifs: output?.gifCount ?? 0,
                  videos: 0,
                  unknown:
                    output?.imageIds.length === photoIds.length
                      ? 0
                      : photoIds.length,
                },
                true
              ),
            })}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t("exportGalleryTitle")}
          </DialogDescription>
        </DialogHeader>
        {format === "compressed" && (
          <StaticOutputNotice ids={output?.imageIds} scope={output} />
        )}

        <div>
          <label
            className="mb-1.5 block font-medium text-[11px] text-muted-foreground uppercase tracking-wider"
            htmlFor="export-format"
          >
            {t("exportFormat")}
          </label>
          <div className="flex gap-2">
            {(["original", "compressed"] as const).map((f) => (
              <button
                className={`flex-1 rounded-[6px] border px-3 py-2 text-[13px] transition-colors ${
                  format === f
                    ? "border-primary/50 bg-primary/10 text-primary"
                    : "border-input text-muted-foreground hover:border-muted-foreground"
                }`}
                disabled={exporting}
                key={f}
                onClick={() => setFormat(f)}
                type="button"
              >
                {f === "original" ? t("exportOriginal") : t("exportCompressed")}
              </button>
            ))}
          </div>
        </div>

        {format === "compressed" && (
          <>
            <div className="flex min-w-0 items-center justify-between gap-3 text-[12px]">
              <span>{t("deliveryKeepSize")}</span>
              <Switch
                ariaLabel={t("deliveryKeepSize")}
                checked={keepSize}
                disabled={exporting}
                onCheckedChange={setKeepSize}
              />
            </div>
            <div>
              <label
                className="mb-1.5 block font-medium text-[11px] text-muted-foreground uppercase tracking-wider"
                htmlFor="export-quality"
              >
                {t("exportQuality", { quality })}
              </label>
              <input
                className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-muted accent-primary"
                disabled={exporting}
                id="export-quality"
                max={100}
                min={10}
                onChange={(e) => setQuality(Number(e.target.value))}
                step={5}
                type="range"
                value={quality}
              />
            </div>
            {!keepSize && (
              <div>
                <label
                  className="mb-1.5 block font-medium text-[11px] text-muted-foreground uppercase tracking-wider"
                  htmlFor="export-max-width"
                >
                  {t("exportMaxWidth", { width: maxWidth })}
                </label>
                <input
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-muted accent-primary"
                  disabled={exporting}
                  id="export-max-width"
                  max={3840}
                  min={640}
                  onChange={(e) => setMaxWidth(Number(e.target.value))}
                  step={160}
                  type="range"
                  value={maxWidth}
                />
              </div>
            )}
            <div className="flex min-w-0 items-center justify-between gap-3 text-[12px]">
              <span>{t("deliveryApplyWatermark")}</span>
              <Switch
                ariaLabel={t("deliveryApplyWatermark")}
                checked={applyWatermark}
                disabled={exporting || watermarkLoading}
                onCheckedChange={setApplyWatermark}
              />
            </div>
            {watermarkLoadFailed && (
              <p className="text-[12px] text-muted-foreground" role="status">
                {t("deliveryWatermarkLoadFailed")}
              </p>
            )}
          </>
        )}

        <PhotoDeliveryOptions
          disabled={exporting}
          keepsOriginalNames={format === "original"}
          onChange={setDisclosure}
          value={disclosure}
        />
        <PhotoDeliverySummary
          count={photoIds.length}
          kind={format === "original" ? "original" : "jpeg"}
          value={disclosure}
          watermarked={applyWatermark}
        />

        <div className="flex min-w-0 items-center justify-between gap-3 text-[12px]">
          <span className="min-w-0">{t("exportOpenAfterExport")}</span>
          <Switch
            ariaLabel={t("exportOpenAfterExport")}
            checked={openAfterExport}
            disabled={exporting}
            onCheckedChange={setOpenAfterExport}
          />
        </div>

        {result && (
          <div
            className={`min-w-0 rounded-[6px] px-3 py-2 text-[12px] ${
              result.error
                ? "bg-destructive/10 text-destructive"
                : "bg-success/10 text-success"
            }`}
          >
            {result.error ? (
              <span className="block [overflow-wrap:anywhere]">
                {result.error}
              </span>
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    className="block truncate"
                    // biome-ignore lint/a11y/noNoninteractiveTabindex: allow keyboard users to read the truncated export summary through Tooltip.
                    tabIndex={0}
                  >
                    {t("exportComplete", {
                      filename: result.filename,
                      count: result.photoCount,
                      size: result.sizeMB,
                    })}
                  </span>
                </TooltipTrigger>
                <TooltipContent className="max-w-[min(28rem,calc(100vw-1rem))] break-all">
                  {t("exportComplete", {
                    filename: result.filename,
                    count: result.photoCount,
                    size: result.sizeMB,
                  })}
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        )}

        {exporting && (
          <div>
            <div className="mb-1.5 text-[11px] text-muted-foreground">
              {t("exportProgress", { count: photoIds.length })}
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div className="h-full w-1/3 animate-[indeterminate_1.5s_ease-in-out_infinite] rounded-full bg-primary" />
            </div>
          </div>
        )}

        <DialogFooter className="flex-wrap">
          {result?.path && !result.error && (
            <button
              className="rounded-md border border-border px-4 py-1.5 text-[13px] hover:bg-muted"
              disabled={exporting}
              onClick={() => {
                if (result.path) {
                  openFolder(result.path);
                }
              }}
              type="button"
            >
              {t("exportOpenFolder")}
            </button>
          )}
          <button
            className="rounded-md border border-border px-4 py-1.5 font-medium text-[13px] text-muted-foreground transition-colors hover:bg-foreground/5 disabled:opacity-40"
            disabled={exporting}
            onClick={onClose}
            type="button"
          >
            {t("cancel")}
          </button>
          <AnimatedActionButton
            className="py-1.5"
            disabled={
              exporting || (format === "compressed" && watermarkLoading)
            }
            icon={
              exporting ? <LoadingSpinner size="sm" variant="inherit" /> : null
            }
            loading={exporting}
            onClick={handleExport}
          >
            {exporting
              ? t("exportProgress", { count: photoIds.length })
              : t("exportAction")}
          </AnimatedActionButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
