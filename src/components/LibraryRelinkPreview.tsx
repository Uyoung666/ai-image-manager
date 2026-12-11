import { ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { libraryReliabilityActions as actions } from "@/actions/library-reliability";
import { LibraryPathText } from "@/components/LibraryPathText";
import { Button } from "@/components/ui/button";
import type { RelinkPreview } from "@/routes/settings.library";
import { libraryErrorKey } from "@/utils/library-error";

export function LibraryRelinkPreview({
  preview,
  busy,
  onClose,
  onChange,
  onApply,
  onRetry,
}: {
  preview: RelinkPreview;
  busy: boolean;
  onClose: () => void;
  onChange: (preview: RelinkPreview) => void;
  onApply: (ids: number[]) => void;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  const [expired, setExpired] = useState(preview.expiresAt <= Date.now());
  useEffect(() => {
    const timer = setTimeout(
      () => setExpired(true),
      Math.max(0, preview.expiresAt - Date.now())
    );
    return () => clearTimeout(timer);
  }, [preview.expiresAt]);
  const [confirmed, setConfirmed] = useState<Set<number>>(new Set());
  const [offset, setOffset] = useState(0);
  const [showMatched, setShowMatched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const visibleItems = preview.items
    .filter((item) => showMatched || item.status !== "matched")
    .sort(
      (a, b) => Number(a.status === "matched") - Number(b.status === "matched")
    );
  async function page(next: number) {
    setLoading(true);
    setError(undefined);
    try {
      onChange(
        await actions.getRelinkInspection(preview.token, next, undefined)
      );
      setOffset(next);
    } catch (cause) {
      setError(libraryErrorKey(cause));
    } finally {
      setLoading(false);
    }
  }
  return (
    <section
      aria-label={t("libraryReliability.relink")}
      className="flex max-h-[max(12rem,calc(100dvh-12rem))] min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground text-xs"
      data-surface="card"
    >
      {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: The focused scrolling region handles Home and End without intercepting its controls. */}
      <section
        aria-label={t("libraryReliability.relinkDescription")}
        className="min-h-0 min-w-0 space-y-3 overflow-y-auto overscroll-contain p-3 focus-visible:outline focus-visible:outline-ring focus-visible:outline-offset-[-2px] min-[480px]:p-4"
        onKeyDown={(event) => {
          if (
            event.target !== event.currentTarget ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey
          ) {
            return;
          }
          if (event.key === "Home" || event.key === "End") {
            event.preventDefault();
            event.currentTarget.scrollTop =
              event.key === "Home" ? 0 : event.currentTarget.scrollHeight;
          }
        }}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: The scrollable preview must be reachable from the keyboard.
        tabIndex={0}
      >
        <h3 className="font-medium text-sm">
          {t("libraryReliability.relink")}
        </h3>
        <p>{t("libraryReliability.relinkDescription")}</p>
        {(preview.duplicateCount ?? 0) > 0 && (
          <p>
            {t("libraryReliability.relinkMerge", {
              count: preview.duplicateCount,
            })}
          </p>
        )}
        {expired && onRetry && (
          <Button disabled={busy} onClick={onRetry} variant="outline">
            {t("libraryReliability.retryLocation")}
          </Button>
        )}
        {error && (
          <p className="text-destructive" role="alert">
            {t(error)}
          </p>
        )}
        {!preview.canApply && (
          <p className="text-destructive" role="alert">
            {t(
              preview.duplicateConflict
                ? "libraryReliability.errors.RELINK_MERGE_CONFLICT"
                : "libraryReliability.relinkBlocked"
            )}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {Object.entries(preview.counts)
            .filter(([, count]) => count > 0)
            .map(([kind, count]) => (
              <span key={kind}>
                {t(`libraryReliability.relinkStatus.${kind}`)} {count}
              </span>
            ))}
        </div>
        {preview.unverifiedPhotoIds.length > 0 && (
          <label className="flex items-start gap-2">
            <input
              checked={confirmed.size === preview.unverifiedPhotoIds.length}
              className="mt-0.5 accent-primary"
              onChange={(event) =>
                setConfirmed(
                  new Set(
                    event.target.checked ? preview.unverifiedPhotoIds : []
                  )
                )
              }
              type="checkbox"
            />
            {t("libraryReliability.relinkWeakAll", {
              count: preview.unverifiedPhotoIds.length,
            })}
          </label>
        )}
        {preview.counts.matched > 0 && (
          <Button
            aria-expanded={showMatched}
            onClick={() => setShowMatched(!showMatched)}
            variant="ghost"
          >
            <ChevronDown
              aria-hidden="true"
              className={showMatched ? "size-3.5 rotate-180" : "size-3.5"}
            />
            {t("libraryReliability.showMatched", {
              count: preview.counts.matched,
            })}
          </Button>
        )}
        {visibleItems.length > 0 && (
          <ul className="min-w-0 space-y-2">
            {visibleItems.map((item) => (
              <li
                className="min-w-0 space-y-1 rounded bg-muted p-2"
                key={item.photoId}
              >
                <p className="font-medium">
                  {t(`libraryReliability.relinkStatus.${item.status}`)}
                </p>
                <p>{t("libraryReliability.oldLocation")}</p>
                <LibraryPathText path={item.oldPath} />
                <p>↓ {t("libraryReliability.newLocation")}</p>
                <LibraryPathText path={item.newPath} />
              </li>
            ))}
          </ul>
        )}
        {preview.total > 100 && (
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={loading || offset === 0 || busy}
              onClick={() => page(Math.max(0, offset - 100))}
              variant="outline"
            >
              {t("libraryReliability.previousPage")}
            </Button>
            <Button
              disabled={
                loading ||
                offset + preview.items.length >= preview.total ||
                busy
              }
              onClick={() => page(offset + 100)}
              variant="outline"
            >
              {t("libraryReliability.nextPage")}
            </Button>
          </div>
        )}
      </section>
      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-border/70 border-t px-3 py-2.5 min-[480px]:px-4">
        <Button disabled={busy} onClick={onClose} variant="ghost">
          {t("cancel")}
        </Button>
        <Button
          disabled={
            busy ||
            loading ||
            expired ||
            !preview.canApply ||
            preview.unverifiedPhotoIds.some((id) => !confirmed.has(id))
          }
          onClick={() => onApply([...confirmed])}
        >
          {t("libraryReliability.applyRelink")}
        </Button>
      </footer>
    </section>
  );
}
