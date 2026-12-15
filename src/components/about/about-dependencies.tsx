import { Pause, Play } from "lucide-react";
import { useInView } from "motion/react";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useReducedMotion } from "@/hooks/use-reduced-motion";

const DEPENDENCIES = [
  { name: "Electron", version: "41" },
  { name: "React", version: "19" },
  { name: "Vite", version: "8" },
  { name: "TypeScript", version: "6" },
  { name: "Tailwind CSS", version: "4" },
  { name: "TanStack Router", version: "1" },
  { name: "TanStack Query", version: "5" },
  { name: "Drizzle ORM", version: "0.44" },
  { name: "better-sqlite3", version: "12" },
  { name: "Sharp", version: "0.34" },
  { name: "ONNX Runtime", version: "1.26" },
  { name: "LanceDB", version: "0.18" },
  { name: "i18next", version: "26" },
  { name: "GSAP", version: "3" },
];

const midpoint = Math.ceil(DEPENDENCIES.length / 2);
const rows = [DEPENDENCIES.slice(0, midpoint), DEPENDENCIES.slice(midpoint)];

function DependencyList({
  items,
  duplicate,
}: {
  items: typeof DEPENDENCIES;
  duplicate?: boolean;
}) {
  return (
    <ul aria-hidden={duplicate} className="about-dependency-list">
      {items.map(({ name, version }) => (
        <li
          className="flex max-w-full items-center gap-2 rounded-full border border-border bg-secondary/60 px-3 py-1.5 text-[12px] text-foreground leading-5"
          key={name}
        >
          <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>{" "}
          <span className="shrink-0 font-medium font-mono text-[11px] text-muted-foreground">
            v{version}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function AboutDependencies() {
  const { t } = useTranslation();
  const heading = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const visible = useInView(viewport);
  const appReduced = useReducedMotion();
  const systemReduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const reduced = appReduced || systemReduced;
  const [paused, setPaused] = useState(false);
  const action = t(paused ? "play" : "pause");
  const Icon = paused ? Play : Pause;

  return (
    <section aria-labelledby={heading} className="min-w-0 space-y-3">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h3
          className="min-w-0 font-semibold text-[14px] text-foreground [overflow-wrap:anywhere]"
          id={heading}
        >
          {t("settingsDependencies")}{" "}
          <span className="font-normal text-[11px] text-muted-foreground">
            ({DEPENDENCIES.length})
          </span>
        </h3>
        {!reduced && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                aria-label={action}
                className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                onClick={() => setPaused((value) => !value)}
                type="button"
              >
                <Icon aria-hidden="true" size={14} />
              </button>
            </TooltipTrigger>
            <TooltipContent>{action}</TooltipContent>
          </Tooltip>
        )}
      </div>
      <div
        className={reduced ? undefined : "about-dependency-marquee"}
        data-paused={paused || !visible}
        id="about-dependencies"
        ref={viewport}
      >
        {reduced ? (
          <DependencyList items={DEPENDENCIES} />
        ) : (
          rows.map((items) => (
            <div className="about-dependency-track" key={items[0].name}>
              <DependencyList items={items} />
              <DependencyList duplicate items={items} />
            </div>
          ))
        )}
      </div>
    </section>
  );
}
