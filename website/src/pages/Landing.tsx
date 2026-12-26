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
import { HEADS } from "@/content/heads";
import { TOTAL_MS } from "@/content/request";
import { AppSection, Mooring } from "@/landing/AppSection";
import { Build } from "@/landing/Build";
import { FlowRun } from "@/landing/FlowRun";
import { Headwaters } from "@/landing/Headwaters";
import { Hero } from "@/landing/Hero";
import { HeroWater, useRequest } from "@/landing/HeroWater";
import { Journey } from "@/landing/Journey";
import { Gates, Locks } from "@/landing/Locks";
import { Plain } from "@/landing/Plain";
import { useDemo } from "@/landing/useDemo";
import { useGroup } from "@/landing/useGroup";
import { usePage } from "@/lib/usePage";

function survey({ page, box, middle }: ReturnType<typeof readPage>, root: HTMLElement, coarse: boolean) {
  const at = (mark: string) => root.querySelector(`[${mark}]`)!;
  const moor = box(at("data-moor"));
  const points = (mark: string) => [...root.querySelectorAll(`[${mark}]`)].map(middle);
  return landingWorld(
    {
      ...page,
      foot: page.foot!,
      fold: box(at("data-fold")).b,
      hero: box(at("data-hero")),
      moor: moor.t + (moor.b - moor.t) * 0.47,
      springs: points("data-spring"),
      locks: points("data-lock"),
    },
    coarse,
  );
}

/**
 * The page measures its sections, draws the land round them and lets one request run from the first screen to the footer.
 *
 * Each section is a file in src/landing. Its text is marked with `data-land`, and where the request should pass a point there is a <Way>:
 * the marks are explained at the top of src/chart/measure.ts. On a wide page the river changes sides where the land does, so a section
 * whose land is on the other side than the one before needs about 270 px of water above it (its padding). Two marks belong to this page
 * alone: `data-spring`, from which a brook runs down to the river (Headwaters), and `data-lock`, where a gate stands across it (Locks).
 */
export function Landing() {
  usePage(HEADS["/"].title, HEADS["/"].description);
  const root = useRef<HTMLDivElement>(null);
  const river = useRef<RiverHandle>(null);
  const reduce = useReducedMotion() ?? false;
  const drawn = useMeasured(root, survey);
  const world = drawn?.world;
  const [progress] = useState(makeProgress);
  const { events, ...request } = useRequest(progress);
  const demo = useDemo(reduce);
  const group = useGroup(reduce);
  const [lit, setLit] = useState(0);
  const [sent, setSent] = useState(false);

  // One request lets itself go, once, after the page has settled.
  const ready = !!world;
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => river.current?.release(), reduce ? 0 : 700);
    return () => clearTimeout(t);
  }, [ready, reduce]);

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
    document.getElementById("app")!.scrollIntoView({ behavior: reduce ? "auto" : "smooth" });
    // The keyboard goes along, or the next Tab would lead back up here.
    document.getElementById("app-title")!.focus({ preventScroll: true });
    demo.tell("start");
  };

  const stops = drawn?.stops ?? NO_STOPS;
  const water = useMemo(() => ({ progress, stops }), [progress, stops]);
  return (
    <WaterContext value={water}>
      <div ref={root} data-water="" className="relative isolate overflow-clip" onClick={onWater}>
        {world && <River ref={river} world={world} events={events} lit={lit} gates={group.ready} />}
        <SiteNav />
        {/* Clicks go through to the water, except on land and on controls. */}
        <main id="main" tabIndex={-1} className="pointer-events-none relative z-10 [&_:is(.land,a,button,input,summary)]:pointer-events-auto">
          <Hero onWatch={watch} />
          {/* Drawn over the whole page, but here in its reading order. */}
          {world && <HeroWater hero={world.hero} request={request} reduce={reduce} onSend={() => release()} sent={sent} />}
          <AppSection demo={demo} />
          {world?.mooring && <Mooring at={world.mooring} state={demo.state} />}
          <Headwaters lit={lit} onLight={setLit} />
          <Locks group={group} />
          <Journey strait={world?.strait} />
          <FlowRun />
          <Plain />
          <Build />
        </main>
        <Footer
          end={
            <>
              <span className="moves text-[17px]">All work done</span>
              <span className="nums ml-2.5 font-mono text-[14px] text-fg-2">{TOTAL_MS} ms (sample)</span>
            </>
          }
        />
        {world && <Gates locks={world.locks} group={group} />}
      </div>
    </WaterContext>
  );
}
