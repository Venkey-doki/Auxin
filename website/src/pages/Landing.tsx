import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useReducedMotion } from "motion/react";
import { sample } from "@/chart/geo";
import { landingWorld } from "@/chart/landing";
import { NO_STOPS, useMeasured, type readPage } from "@/chart/measure";
import { makeProgress } from "@/chart/progress";
import { River, type RiverHandle } from "@/chart/River";
import { WaterContext } from "@/chart/water";
import { Footer } from "@/components/Footer";
import { SiteNav } from "@/components/SiteNav";
import { TOTAL_MS } from "@/content/request";
import { AppSection, Mooring } from "@/landing/AppSection";
import { Build } from "@/landing/Build";
import { Hero } from "@/landing/Hero";
import { HeroWater, useRequest } from "@/landing/HeroWater";
import { Journey } from "@/landing/Journey";
import { useDemo } from "@/landing/useDemo";
import { usePage } from "@/lib/usePage";

function survey({ page, box }: ReturnType<typeof readPage>, root: HTMLElement, coarse: boolean) {
  const at = (mark: string) => root.querySelector(`[${mark}]`)!;
  const moor = box(at("data-moor"));
  return landingWorld({ ...page, foot: page.foot!, fold: box(at("data-fold")).b, hero: box(at("data-hero")), moor: moor.t + (moor.b - moor.t) * 0.47 }, coarse);
}

/**
 * The page measures its sections, draws the land round them and lets one request run from the first screen to the footer.
 *
 * To add a section, write it in src/landing and put it between the others in <main>. Mark its text with `data-land` and, if the request
 * should pass a point in it, set a <Way> there: the marks are explained at the top of src/chart/measure.ts. The river changes sides where
 * the land does: `right` until the Journey, `left` after it. A section that turns it back needs 300 px of water above it (its padding).
 */
export function Landing() {
  usePage(
    "Auxin: run the whole stack, follow every request",
    "Point Auxin at the folder that holds your repos. It finds the services, starts them in order, and shows where a request went and how long each step took.",
  );
  const root = useRef<HTMLDivElement>(null);
  const river = useRef<RiverHandle>(null);
  const reduce = useReducedMotion() ?? false;
  const drawn = useMeasured(root, survey);
  const world = drawn?.world;
  const [progress] = useState(makeProgress);
  const { events, ...request } = useRequest(progress);
  const demo = useDemo(reduce);
  const [sent, setSent] = useState(false);

  // One request lets itself go, once, after the page has settled.
  const ready = !!world;
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => river.current?.release(), reduce ? 0 : 700);
    return () => clearTimeout(t);
  }, [ready, reduce]);

  // When the land is drawn anew under a travelling request, it sets out again.
  const travelling = useRef(false);
  useEffect(() => {
    travelling.current = request.phase === "travelling";
  }, [request.phase]);
  useEffect(() => {
    if (travelling.current) river.current?.release();
  }, [world]);

  const release = useCallback((from?: [number, number]) => {
    setSent(true);
    river.current?.release(from);
  }, []);
  const onWater = (e: MouseEvent<HTMLDivElement>) => {
    if (!world || (e.target as Element).closest("a,button,iframe,.land")) return;
    const o = root.current!.getBoundingClientRect();
    const [x, y] = [e.clientX - o.left, e.clientY - o.top];
    if (sample(world.field, world.field.dist, x, y) < 2) return;
    if (y < world.hero.bottom) release([x, y]);
    else river.current?.drift([x, y]);
  };
  const watch = () => {
    document.getElementById("app")?.scrollIntoView({ behavior: reduce ? "auto" : "smooth" });
    demo.tell("start");
  };

  const stops = drawn?.stops ?? NO_STOPS;
  const water = useMemo(() => ({ progress, stops }), [progress, stops]);
  return (
    <WaterContext value={water}>
      <div ref={root} data-water="" className="relative isolate overflow-clip" onClick={onWater}>
        {world && <River ref={river} world={world} events={events} />}
        <SiteNav />
        {/* Clicks go through to the water, except on land and on controls. */}
        <main id="main" tabIndex={-1} className="pointer-events-none relative z-10 [&_:is(.land,a,button,input,summary)]:pointer-events-auto">
          <Hero onWatch={watch} />
          <AppSection demo={demo} />
          <Journey strait={world?.strait} />
          <Build />
        </main>
        <Footer
          end={
            <>
              <span className="moves text-[17px]">Request answered</span>
              <span className="nums ml-2.5 font-mono text-[14px] text-fg-2">{TOTAL_MS} ms</span>
            </>
          }
        />
        {world && <HeroWater hero={world.hero} request={request} reduce={reduce} onSend={() => release()} sent={sent} />}
        {world?.mooring && <Mooring at={world.mooring} running={demo.running} />}
      </div>
    </WaterContext>
  );
}
