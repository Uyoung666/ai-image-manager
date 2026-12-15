import { ArrowUpRight } from "lucide-react";
import { type ReactElement, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { openExternalLink } from "@/actions/shell";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { InspirationSite } from "@/content/inspiration";

export function useVisitSite() {
  const { t } = useTranslation();
  return async (site: InspirationSite) => {
    try {
      await openExternalLink(site.url);
    } catch {
      toast.error(t("aboutOpenFailed"));
    }
  };
}

export function SiteHint({
  children,
  site,
  preview = false,
}: {
  children: ReactElement;
  site: InspirationSite;
  preview?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>
        {preview
          ? t("inspiration.show", { name: site.name })
          : t("inspiration.open", { name: new URL(site.url).hostname })}
      </TooltipContent>
    </Tooltip>
  );
}

export function Cover({ site }: { site: InspirationSite }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span className="flex size-full items-center justify-center bg-secondary p-2 text-center text-foreground text-xs [overflow-wrap:anywhere]">
        {site.name}
      </span>
    );
  }
  return (
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: Local file decode fallback only.
    <img
      alt=""
      className="size-full object-cover"
      draggable={false}
      height={1200}
      onError={() => setFailed(true)}
      src={site.cover}
      width={900}
    />
  );
}

export function SiteCard({ site }: { site: InspirationSite }) {
  const { t } = useTranslation();
  const visit = useVisitSite();
  return (
    <SiteHint site={site}>
      <button
        aria-describedby={`note-${site.id}`}
        aria-label={t("inspiration.open", { name: site.name })}
        className="inspiration-card flex min-w-0 cursor-pointer flex-col items-start gap-1 rounded-[10px] text-left [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-4"
        onClick={() => visit(site)}
        type="button"
      >
        <span className="mb-2 block aspect-[3/4] w-full overflow-hidden rounded-[10px] bg-secondary">
          <Cover site={site} />
        </span>
        <span className="flex w-full items-center gap-1 font-semibold text-[14px]">
          <span className="min-w-0">{site.name}</span>
          <ArrowUpRight
            aria-hidden="true"
            className="shrink-0 text-muted-foreground"
            size={14}
          />
        </span>
        <span
          className="max-w-full text-[12px] text-muted-foreground leading-relaxed"
          id={`note-${site.id}`}
        >
          {t(`inspiration.note.${site.id}`)}
        </span>
      </button>
    </SiteHint>
  );
}
