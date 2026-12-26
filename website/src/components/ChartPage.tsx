import { useMemo, useRef, useState, type ReactNode } from "react";
import { useMeasured } from "@/chart/measure";
import { pageWorld } from "@/chart/page";
import { makeProgress } from "@/chart/progress";
import { StillRiver } from "@/chart/StillRiver";
import { WaterContext } from "@/chart/water";
import { inTab } from "@/content/heads";
import { usePage } from "@/lib/usePage";
import { cn } from "@/lib/utils";
import { Footer } from "./Footer";
import { SiteNav } from "./SiteNav";

/**
 * An inner page: site navigation, still water, whatever land its content marks, and the footer.
 *
 * Write ordinary HTML inside it and mark the boxes: how is written at the top of chart/measure.ts. In short: every text to read stands in
 * `<div data-land="left | right | full | island" className="land relative ...">`, everything else is water. Two or more <Way> in the page
 * make a line of the request that draws itself as the reader scrolls; `end` then adds the gauge in the footer where it stops.
 * Leave the first 78 px to the navigation.
 */
export function ChartPage({
  title,
  description,
  end,
  className,
  children,
}: {
  /** For the tab, as "Title · Auxin". */
  title: string;
  /** For search results: one or two sentences. */
  description: string;
  /** The lettering at the end of the page's line. Only for a page with a line. */
  end?: ReactNode;
  /** For <main>, whose box is as wide as the page. */
  className?: string;
  children: ReactNode;
}) {
  usePage(inTab(title), description);
  const root = useRef<HTMLDivElement>(null);
  const [progress] = useState(makeProgress);
  const drawn = useMeasured(root, ({ page }, _, coarse) => pageWorld(page, coarse));
  const stops = drawn?.stops;
  const water = useMemo(() => ({ progress, stops: stops ?? new Map<Element, number>() }), [progress, stops]);
  const world = drawn?.world;
  return (
    <WaterContext value={water}>
      <div ref={root} data-water="" className={cn("relative isolate flex min-h-svh flex-col overflow-clip", !world && "unsurveyed")}>
        {world && <StillRiver chart={world} line={world.main} anchors={world.anchors} progress={progress} />}
        <SiteNav />
        <main id="main" tabIndex={-1} className={cn("relative z-10 grow", className)}>
          {children}
        </main>
        <Footer end={end} />
      </div>
    </WaterContext>
  );
}
