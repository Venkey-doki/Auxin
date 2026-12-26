/**
 * HOW A SECTION STANDS IN THE WATER
 *
 * A page writes ordinary HTML and marks its boxes. The chart measures them, draws land under what is read and water everywhere else,
 * and draws again when anything changes size. Nothing here needs a coordinate. The marks work on the landing page and inside <ChartPage>.
 *
 *   data-land="right"    Text on land that runs off the right edge of the page. The river passes on its left. The default: plain `data-land`.
 *   data-land="left"     The same, from the left edge. The river passes on its right.
 *   data-land="full"     Land from side to side. A strip of water stays above and below it.
 *   data-land="island"   Land with water all round it.
 *   data-land-narrow     What it is below 1200 px instead, if it must be named: "full" or "island". Without it "left" and "right" both
 *                        become one bank with the river in the left margin, as on the first screen of a phone.
 *   data-apart           Water between this land and the one above it. Without it, lands on the same side that follow each other are one bank.
 *                        `data-apart="wide"` asks for it only from 1200 px on.
 *   data-way             A gauge on the line of the request: the line passes exactly through the middle of this element, in the order of the page,
 *                        and finds its own way between gauges by water. Use <Way> from components/Way.tsx, which also lights up as it is passed.
 *                        Set it on water: over land the line is drawn in ink.
 *   data-keep            Lettering that stands on water. The current thins out behind it, and the line goes round it.
 *   data-strait          The river pulled straight, from left to right (from top to bottom on a narrow page): the box is the water itself.
 *                        What stands below it is land from the left. See landing/Journey.tsx.
 *   data-foot            Where the last water begins. The footer has it.
 *
 * Give the element that has `data-land` the classes `land relative` (ink on paper) and leave room round it, on a wide page about:
 *   64 px to the river at its side, 200 px or more from a land above it on the other side, 24 px or more from anything else.
 *   Below 1200 px the river needs a left margin of 46 px (`pl-[2.9rem]`, `sm:pl-20`), or the land becomes "full".
 * A land's box is the text on it, not a card: it gets no border, no radius and no shadow. What stands on water gets the class `water`.
 */
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { Box } from "./chart";
import { isWide, type LandBox, type Side } from "./banks";
import type { Pt } from "./geo";

export interface PageBoxes {
  W: number;
  H: number;
  lands: LandBox[];
  straits: Box[];
  ways: Pt[];
  keep: Box[];
  foot?: number;
}

/** Reads the marks of a page. `box` gives any element's box on it, and `middle` the middle of that. */
export function readPage(root: HTMLElement) {
  const o = root.getBoundingClientRect();
  const box = (n: Element): Box => {
    const r = n.getBoundingClientRect();
    return { l: r.left - o.left, t: r.top - o.top, r: r.right - o.left, b: r.bottom - o.top };
  };
  const middle = (n: Element): Pt => {
    const b = box(n);
    return [(b.l + b.r) / 2, (b.t + b.b) / 2];
  };
  // What a breakpoint hides has no box.
  const shown = (mark: string) => [...root.querySelectorAll(`[${mark}]`)].filter((n) => n.getClientRects().length > 0);
  const gauges = shown("data-way");
  const foot = shown("data-foot")[0];
  const page: PageBoxes = {
    W: o.width,
    H: o.height,
    lands: shown("data-land").map((n) => ({
      ...box(n),
      side: ((!isWide() && n.getAttribute("data-land-narrow")) || n.getAttribute("data-land") || "right") as Side,
      apart: n.hasAttribute("data-apart") && (n.getAttribute("data-apart") !== "wide" || isWide()),
    })),
    straits: shown("data-strait").map(box),
    ways: gauges.map(middle),
    keep: shown("data-keep")
      .map(box)
      .filter((b) => b.r - b.l > 1),
    foot: foot && box(foot).t,
  };
  return { page, gauges, box, middle };
}

/** Which gauge stands where along the line, in px. */
export type Stops = ReadonlyMap<Element, number>;
export const NO_STOPS: Stops = new Map();

/**
 * Draws a page's chart from its marks: before the first paint, and again in the same frame when something changes size.
 * `draw` gets the marks and the root, and gives back anything with the `stops` of the gauges, in the order they were read.
 * `coarse` asks it for a quicker drawing on a grid of twice the size: only while the window is being resized.
 */
export function useMeasured<T extends { stops: number[] }>(
  root: RefObject<HTMLElement | null>,
  draw: (read: ReturnType<typeof readPage>, root: HTMLElement, coarse: boolean) => T,
) {
  const [drawn, setDrawn] = useState<{ world: T; stops: Stops }>();
  const latest = useRef(draw);
  const again = useRef<() => void>(undefined);
  // A page that is given other content may keep its size: look again whenever it is rendered. This costs a measurement, not a drawing.
  useLayoutEffect(() => {
    latest.current = draw;
    again.current?.();
  });
  useLayoutEffect(() => {
    const el = root.current!;
    let key = "";
    let timer = 0;
    // What one drawing takes, in ms.
    const cost = { fine: 0, coarse: 0 };
    let rough = false;
    const measure = (coarse = false, refine = false) => {
      const read = readPage(el);
      // Only the straight river of a wide page is drawn for the height of the window. On a phone that changes with the browser's bar.
      const k = JSON.stringify([read.page, isWide() && innerHeight], (_, v) => (typeof v === "number" ? Math.round(v) : v));
      if (k === key && !(refine && rough)) return;
      key = k;
      rough = coarse;
      const from = performance.now();
      const world = latest.current(read, el, coarse);
      cost[coarse ? "coarse" : "fine"] = performance.now() - from;
      setDrawn({ world, stops: new Map(read.gauges.map((n, i) => [n, world.stops[i]])) });
    };
    let first = true;
    const resized = () => {
      if (first) return void (first = false);
      clearTimeout(timer);
      if (cost.fine < 40) return flushSync(() => measure());
      // The land keeps to its text while the window changes, and is drawn finely once it has settled.
      if (cost.coarse < 90) flushSync(() => measure(true));
      timer = window.setTimeout(() => {
        cost.coarse = 0;
        measure(false, true);
      }, 140);
    };
    measure();
    again.current = () => measure();
    const ro = new ResizeObserver(resized);
    ro.observe(el);
    // The lands themselves too: text can change places without changing the height of the page.
    el.querySelectorAll("[data-land]").forEach((n) => ro.observe(n));
    void document.fonts.ready.then(() => again.current?.());
    return () => {
      again.current = undefined;
      clearTimeout(timer);
      ro.disconnect();
    };
  }, [root]);
  return drawn;
}
