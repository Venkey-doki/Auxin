/**
 * The water beside a worked example: its own route, with a gauge for each service, store and queue. A gauge lights when the reader comes
 * to the step that brings it in, and a request can be sent through. On a wide page it stands beside the text, and else it is a strip.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useReducedMotion } from "motion/react";
import { Send, X } from "lucide-react";
import { Link } from "react-router";
import { Head } from "@/components/Head";
import { Pool } from "@/components/Pool";
import { Ring } from "@/components/Ring";
import { Button } from "@/components/ui/button";
import type { Example, Place, Print, Stop } from "@/content/examples/types";
import { cn } from "@/lib/utils";
import { line, nearest, noise, part, pointAt, route, spline, type Pt, type Route } from "./geo";

export const isStop = (p: Pt | Stop): p is Stop => !Array.isArray(p);

/* ---------- the request ---------- */

/** Ms for the way from one stop to the next, for a look round there, and for a wait of a second. */
const TRAVEL = 620;
const LOOK = 170;
const WAIT = 1700;

export interface Run {
  /** How many stops it has come to; undefined before the first request. */
  at?: number;
  /** It lies in a queue, or with a slow service. */
  waiting: boolean;
  going: boolean;
  /** Counts the requests, so that a gauge answers each one. */
  no: number;
}

type Move = (leg: number, part: number) => void;

/** Sends the request along the stops. Who follows it is told on every frame which leg it is on and how far along. */
export function useRun(stops: Stop[]) {
  const reduce = useReducedMotion() ?? false;
  const [run, setRun] = useState<Run>({ waiting: false, going: false, no: 0 });
  const move = useRef<Move>(undefined);
  const waited = useRef<HTMLSpanElement>(null);
  const raf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  const send = useCallback(() => {
    cancelAnimationFrame(raf.current);
    const last = stops.length;
    if (reduce) return setRun((r) => ({ at: last, waiting: false, going: false, no: r.no + 1 }));
    setRun((r) => ({ at: 0, waiting: false, going: true, no: r.no + 1 }));
    let leg = 0;
    let since: number | undefined;
    let there = false;
    const step = (now: number) => {
      since ??= now;
      const t = now - since;
      const stop = stops[leg];
      const wait = stop.waits ? Math.max(600, (stop.waits.ms / 1000) * WAIT) : 0;
      if (!there) {
        const f = Math.min(1, t / TRAVEL);
        move.current?.(leg, f < 0.5 ? 2 * f * f : 1 - (-2 * f + 2) ** 2 / 2);
        if (f === 1) {
          there = true;
          since = now;
          const at = leg + 1;
          setRun((r) => ({ ...r, at, waiting: wait > 0 }));
        }
      } else {
        if (wait && waited.current) waited.current.textContent = String(Math.round(Math.min(1, t / wait) * stop.waits!.ms));
        if (t >= wait + LOOK) {
          leg += 1;
          there = false;
          since = now;
          if (wait) setRun((r) => ({ ...r, waiting: false }));
          if (leg === last) return setRun((r) => ({ ...r, going: false }));
        }
      }
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  }, [stops, reduce]);
  const follow = useCallback((told: Move) => {
    move.current = told;
    return () => (move.current = undefined);
  }, []);
  return { run, send, follow, waited };
}

/** Every line Auxin shows for the request, with the number of stops after which it is there. */
function printsOf(stops: Stop[]): (Print & { after: number; wait?: boolean })[] {
  return stops.flatMap((s, i) => [
    ...(s.prints ?? []).map((p) => ({ ...p, after: i + 1 })),
    ...(s.waits ? [{ ...s.waits.print, after: i + 1, wait: true }] : []),
  ]);
}

/* ---------- what the reader has come to ---------- */

/** The step in the text that is being read: the last one whose heading has come up past the middle of the window. -1 above the first. */
export function useReading(ids: string[]) {
  const [at, setAt] = useState(-1);
  useEffect(() => {
    let raf = 0;
    const look = () => {
      raf = 0;
      const line = innerHeight * 0.58;
      const passed = ids.filter((id) => (document.getElementById(id)?.getBoundingClientRect().top ?? Infinity) < line).length;
      const end = scrollY + innerHeight > document.documentElement.scrollHeight - 80;
      setAt(end ? ids.length - 1 : passed - 1);
    };
    const ask = () => void (raf ||= requestAnimationFrame(look));
    look();
    addEventListener("scroll", ask, { passive: true });
    addEventListener("resize", ask);
    return () => {
      cancelAnimationFrame(raf);
      removeEventListener("scroll", ask);
      removeEventListener("resize", ask);
    };
  }, [ids]);
  return at;
}

/* ---------- drawing ---------- */

function useSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState<Pt>();
  useLayoutEffect(() => {
    const el = ref.current!;
    const look = () => setSize([el.clientWidth, el.clientHeight]);
    look();
    const ro = new ResizeObserver(look);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/** The line, cut at its stops: leg n leads to stop n. */
interface Legs {
  whole: Route;
  ends: number[];
  legs: string[];
}
function cut(points: Pt[], stopAt: number[]): Legs {
  const whole = route(spline(points, false));
  const ends: number[] = [];
  // Each stop is looked for after the one before: the line can pass a gauge twice.
  for (const n of stopAt) {
    const from = ends[ends.length - 1] ?? 0;
    const rest = route(whole.pts.filter((_, i) => whole.len[i] >= from));
    const direct = n ? Math.hypot(points[n][0] - points[n - 1][0], points[n][1] - points[n - 1][1]) * 0.5 : 0;
    const ahead = route(rest.pts.filter((_, i) => rest.len[i] >= direct));
    ends.push(ahead.pts.length > 1 ? from + direct + nearest(ahead, points[n]) : whole.total);
  }
  const legs = ends.map((to, i) => line(part(whole, i ? ends[i - 1] : 0, to)));
  return { whole, ends, legs };
}

/** The line and the request on it. */
function Line({ legs, lit, run, follow }: { legs: Legs; lit: boolean[]; run: Run; follow: ReturnType<typeof useRun>["follow"] }) {
  const dot = useRef<SVGGElement>(null);
  const paths = useRef<(SVGPathElement | null)[]>([]);
  const sent = run.at !== undefined;
  useLayoutEffect(
    () =>
      follow((leg, part) => {
        const from = leg ? legs.ends[leg - 1] : 0;
        const [x, y] = pointAt(legs.whole, from + (legs.ends[leg] - from) * part);
        dot.current?.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
        paths.current[leg]?.style.setProperty("stroke-dashoffset", String(1 - part));
      }),
    [legs, follow],
  );
  return (
    <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" fill="none" strokeLinejoin="round" aria-hidden="true">
      <path d={legs.legs.join("")} stroke="var(--color-paper)" strokeOpacity={0.3} strokeWidth={1.25} />
      {legs.legs.map((d, i) => {
        const on = sent ? run.at! > i : lit[i];
        return (
          <path
            // Another request begins with an empty line.
            key={`${run.no}-${i}`}
            ref={(el) => void (paths.current[i] = el)}
            d={d}
            pathLength={1}
            stroke="var(--color-paper)"
            strokeOpacity={0.92}
            strokeWidth={1.75}
            strokeDasharray="1 1.001"
            // While the request is on this leg, `follow` draws it.
            style={{ strokeDashoffset: on ? 0 : 1, transition: sent ? undefined : "stroke-dashoffset 1s var(--ease-out)" }}
          />
        );
      })}
      {run.going && !run.waiting && (
        <g ref={dot} transform="translate(-99 -99)">
          <Head />
        </g>
      )}
    </svg>
  );
}

const LABEL = {
  right: "left-[22px] -translate-y-1/2",
  left: "right-[22px] -translate-y-1/2 text-right",
  below: "top-[20px] -translate-x-1/2 text-center",
  above: "bottom-[16px] -translate-x-1/2 text-center",
};
const POOL_LABEL = {
  right: "left-[46px] -translate-y-1/2",
  left: "right-[46px] -translate-y-1/2 text-right",
  below: "top-[34px] -translate-x-1/2 text-center",
  above: "bottom-[34px] -translate-x-1/2 text-center",
};

/** Which places are lit, and which of them the request is at. */
interface View {
  stops: Stop[];
  run: Run;
  brought: Set<string>;
}
function stateOf({ stops, run, brought }: View, id: string) {
  if (run.at === undefined) return { state: brought.has(id) ? ("lit" as const) : ("still" as const), hit: brought.has(id) ? 1 : 0, failed: false };
  const passed = stops.slice(0, run.at);
  const times = passed.filter((s) => s.to === id).length;
  const here = passed[passed.length - 1]?.to === id;
  const failed = passed.some((s) => s.to === id && [...(s.prints ?? []), ...(s.waits ? [s.waits.print] : [])].some((p) => p.failed));
  return {
    state: run.waiting && here ? ("waiting" as const) : times || !run.going ? ("lit" as const) : ("still" as const),
    hit: times && run.no * 100 + times,
    failed: failed && !(run.waiting && here),
  };
}

interface Props {
  example: Example;
  /** The step being read, by its place in the text. */
  reading: number;
  run: ReturnType<typeof useRun>;
  stops: Stop[];
}

/** The step that a gauge leads to. */
const stepOf = (e: Example, p: Place) => e.steps.find((s) => s.brings?.includes(p.id))!;
const broughtBy = (e: Example, reading: number) => new Set(e.steps.slice(0, reading + 1).flatMap((s) => s.brings ?? []));
/** A leg is lit once both its ends are. */
const litLegs = (stops: Stop[], brought: Set<string>) => stops.map((s, i) => brought.has(s.to) && (!i || brought.has(stops[i - 1].to)));

/** The route on open water, beside the text. */
export function RouteChart({ example: e, reading, run: { run, send, follow, waited }, stops }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const size = useSize(box);
  const [w, h] = size ?? [0, 0];
  const points = useMemo(
    () => (w ? e.way.map((p): Pt => (isStop(p) ? e.places.find((q) => q.id === p.to)!.at : p)).map(([x, y]): Pt => [(x / 100) * w, (y / 100) * h]) : undefined),
    [e, w, h],
  );
  const stopAt = useMemo(() => e.way.flatMap((p, i) => (isStop(p) ? i : [])), [e]);
  const legs = useMemo(() => (points ? cut(points, stopAt) : undefined), [points, stopAt]);
  const brought = useMemo(() => broughtBy(e, reading), [e, reading]);
  const view = { stops, run, brought };
  const lit = litLegs(stops, brought);
  return (
    <div className="water flex h-full flex-col">
      <div ref={box} className="relative min-h-0 flex-1">
        {legs && <Line legs={legs} lit={lit} run={run} follow={follow} />}
        <ul aria-label="What the request passes">
          {e.places.map((p) => {
            const { state, hit, failed } = stateOf(view, p.id);
            const waiting = state === "waiting";
            return (
              <li key={p.id} className="absolute size-0" style={{ left: `${p.at[0]}%`, top: `${p.at[1]}%` }}>
                {p.kind === "queue" ? (
                  <Pool r={36} state={state} />
                ) : (
                  <Ring state={state} color={failed ? "var(--color-bad)" : p.color} hit={hit} failed={failed} className="absolute -top-[30px] -left-[30px]" />
                )}
                <Link
                  to={`#${stepOf(e, p).id}`}
                  className={cn("group absolute block rounded-[3px] py-1 leading-tight whitespace-nowrap", (p.kind === "queue" ? POOL_LABEL : LABEL)[p.label])}
                >
                  <span className="stands block text-[16px] underline-offset-4 group-hover:underline">{p.name}</span>
                  {waiting ? (
                    <span className="moves nums block text-[14.5px] text-warm">
                      {p.kind === "queue" ? "waiting" : "working"} <span ref={waited}>0</span> ms
                    </span>
                  ) : (
                    <span className="block text-[14px] text-fg-2">{p.about}</span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="flex-none pt-4">
        <p className="h-6 truncate text-[15px] leading-6 text-fg-2">
          {reading >= 0 && (
            <>
              <span className="nums">Step {reading + 1}:</span> <span className="text-fg">{e.steps[reading].title}</span>
            </>
          )}
        </p>
        <SendAndPrints send={send} label={e.send} stops={stops} lit={lit} run={run} className="mt-3" />
      </div>
    </div>
  );
}

function SendAndPrints({ send, label, className, ...prints }: { send: () => void; label: string; className?: string } & Parameters<typeof Prints>[0]) {
  return (
    <div className={className}>
      <Button onClick={send} className="stands h-11 gap-2 rounded-[4px] bg-paper px-4 text-[15px] text-ink hover:bg-paper-hi">
        <Send /> {label}
      </Button>
      <Prints {...prints} />
    </div>
  );
}

/** What Auxin shows for the request. It can be read from the start. A line lights with its leg of the route, or as the request goes through. */
function Prints({ stops, lit, run }: { stops: Stop[]; lit: boolean[]; run: Run }) {
  const prints = useMemo(() => printsOf(stops), [stops]);
  const wide = Math.max(...prints.map((p) => p.who.length));
  return (
    <figure className="mt-5">
      <ol className="space-y-1 text-[14.5px] leading-[1.45]">
        {prints.map((p, i) => {
          const on = run.at === undefined ? lit[p.after - 1] : run.at >= p.after && !(p.wait && run.waiting && run.at === p.after);
          return (
            <li key={i} className={cn("flex items-baseline gap-3 transition-colors duration-300", on ? "text-fg" : "text-fg-2")}>
              <span className="stands flex-none" style={{ width: `${Math.min(wide, 14) * 0.62 + 0.4}em` }}>
                {p.who}
              </span>
              <span className={cn("min-w-0", on && p.failed && "text-bad")}>
                {p.failed && <X className="mr-1 -ml-0.5 inline size-4 align-[-0.18em]" aria-hidden />}
                <span className={cn(p.wait && !p.failed && "moves")}>{p.did}</span>
                {p.ms !== undefined && <span className="nums ml-2.5 font-mono text-[12.5px] whitespace-nowrap">{p.ms} ms</span>}
                {p.failed && <span className="ml-2.5">failed</span>}
              </span>
            </li>
          );
        })}
      </ol>
      <figcaption className="moves mt-3 text-[14px] text-fg-3">
        From a run of these files.{prints.some((p) => p.ms !== undefined) && " Your times will differ."}
      </figcaption>
    </figure>
  );
}

/** Water across the text, with a coast above and below. `stuck` at the top of the window it has none above. */
function strip(w: number, h: number, stuck = false) {
  const shore = (y: number, seed: number, amp: number): Pt[] =>
    Array.from({ length: Math.ceil(w / 6) + 3 }, (_, i): Pt => [(i - 1) * 6, y + amp * (noise((i * 6) / 88 + seed, 2) + 0.5 * noise((i * 6) / 31, seed))]);
  const top: Pt[] = stuck
    ? [
        [-6, 0],
        [w + 6, 0],
      ]
    : shore(7, 3, 4);
  const foot = shore(h - 7, 8, 4);
  const inside = (pts: Pt[], by: number) => line(pts.map(([x, y]): Pt => [x, y + by]));
  return {
    water: `${line(top)}L${line([...foot].reverse()).slice(1)}Z`,
    echoes: [4, 9, 15].map((by) => (stuck ? "" : inside(top, by)) + inside(foot, -by)),
  };
}

function Water({ size: [w, h], stuck }: { size: Pt; stuck?: boolean }) {
  const { water, echoes } = useMemo(() => strip(w, h, stuck), [w, h, stuck]);
  return (
    <svg className="absolute inset-0 size-full" aria-hidden="true">
      <path d={water} fill="var(--color-rail)" />
      {echoes.map((d, i) => (
        <path key={i} d={d} fill="none" stroke="var(--color-fg)" strokeOpacity={[0.5, 0.28, 0.14][i]} />
      ))}
    </svg>
  );
}

/** Px: how tall the strip is. */
const STRIP = 84;

/**
 * The same route in water across the text, for a page without room beside it. Its gauges stay at the top of the window as a strip,
 * while the button and what Auxin shows scroll away with the text.
 */
export function RouteStrip(props: Props) {
  const { example: e, reading, run, stops } = props;
  const lake = useRef<HTMLDivElement>(null);
  const size = useSize(lake);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const look = () => setStuck(lake.current!.getBoundingClientRect().top < 0);
    look();
    addEventListener("scroll", look, { passive: true });
    return () => removeEventListener("scroll", look);
  }, []);
  return (
    <>
      <div className="sticky top-0 z-20 mt-9">
        <Strip {...props} stuck={stuck} />
      </div>
      <div ref={lake} className="water relative px-5 pb-9 md:px-[5vw]" style={{ marginTop: -STRIP, paddingTop: STRIP + 12 }}>
        {size && <Water size={size} />}
        <SendAndPrints send={run.send} label={e.send} stops={stops} lit={litLegs(stops, broughtBy(e, reading))} run={run.run} className="relative" />
      </div>
    </>
  );
}

function Strip({ example: e, reading, run: { run, send, follow, waited }, stops, stuck }: Props & { stuck: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const size = useSize(box);
  const w = size?.[0] ?? 0;
  // The gauges stand in the order in which the request first reaches them.
  const places = useMemo(() => [...new Set(stops.map((s) => s.to))].map((id) => e.places.find((p) => p.id === id)!), [e, stops]);
  const y = 31;
  const room = w - 84;
  const xOf = useCallback((id: string) => ((places.findIndex((p) => p.id === id) + 0.5) / places.length) * room, [places, room]);
  const points = useMemo(() => (w ? [[-20, y] as Pt, ...stops.map((s): Pt => [xOf(s.to), y])] : undefined), [w, stops, xOf]);
  const legs = useMemo((): Legs | undefined => {
    if (!points) return;
    // A straight line there and back, so its length says where a stop is.
    const whole = route(points);
    return { whole, ends: points.slice(1).map((_, i) => whole.len[i + 1]), legs: points.slice(1).map((p, i) => line([points[i], p])) };
  }, [points]);
  const brought = useMemo(() => broughtBy(e, reading), [e, reading]);
  const view = { stops, run, brought };
  return (
    <div ref={box} className="water relative" style={{ height: STRIP }}>
      {size && stuck && <Water size={size} stuck />}
      {legs && <Line legs={legs} lit={litLegs(stops, brought)} run={run} follow={follow} />}
      <ul aria-label="What the request passes">
        {w > 0 &&
          places.map((p) => {
            const { state, hit, failed } = stateOf(view, p.id);
            return (
              <li key={p.id} className="absolute size-0" style={{ left: xOf(p.id), top: y }}>
                {p.kind === "queue" ? (
                  <Pool r={15} state={state} />
                ) : (
                  <Ring state={state} color={failed ? "var(--color-bad)" : p.color} hit={hit} failed={failed} className="absolute -top-[30px] -left-[30px]" />
                )}
                <Link
                  to={`#${stepOf(e, p).id}`}
                  className={cn(
                    "stands absolute top-[-22px] flex h-[60px] -translate-x-1/2 items-end justify-center truncate text-[12.5px] leading-none whitespace-nowrap sm:text-[14px]",
                    state === "waiting" && "text-warm",
                  )}
                  style={{ width: room / places.length - 4 }}
                >
                  <span className="truncate pb-0.5">
                    {state === "waiting" ? (
                      <>
                        <span ref={waited} className="nums">
                          0
                        </span>{" "}
                        ms
                      </>
                    ) : (
                      (p.short ?? p.name)
                    )}
                  </span>
                </Link>
              </li>
            );
          })}
      </ul>
      <Button
        onClick={send}
        aria-label={e.send}
        title={e.send}
        className={cn("absolute top-[20px] right-4 size-11 rounded-[4px] bg-paper p-0 text-ink hover:bg-paper-hi sm:right-6", !stuck && "invisible")}
      >
        <Send />
      </Button>
    </div>
  );
}

/** Says once how a request went, for a reader who can't see it. */
export function RouteNews({ run, stops }: { run: Run; stops: Stop[] }) {
  const failed = new Set(printsOf(stops).flatMap((p) => (p.failed ? `${p.who} failed: ${p.did}.` : [])));
  return (
    <p className="sr-only" aria-live="polite">
      {run.at !== undefined && !run.going && ([...failed].join(" ") || "The request has gone through all of its stops.")}
    </p>
  );
}
