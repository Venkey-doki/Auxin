import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import { useReducedMotion } from "motion/react";
import { line, pointAt } from "@/chart/geo";
import { Head } from "@/components/Head";
import { whole } from "@/components/doc";
import { Ring } from "@/components/Ring";
import { Button } from "@/components/ui/button";
import { QUESTIONS, STOPS, type Stop } from "@/content/mcp";
import { cn } from "@/lib/utils";
import { useWays } from "./useWays";

/** Each question's way by its marks: out of the island, through its stops, and back in on the other side. */
const WAYS = QUESTIONS.map((q) => ["out", ...q.way.map((w) => w.at), ...(q.way.length > 2 ? ["bend"] : []), "in"]);
/** Px the request travels in a second, and how long it stays at each stop, in ms. */
const SPEED = 620;
const STAY = 420;

/** Where the gauges stand: on a wide page round the island, on a narrow one below it. */
const AT: Record<Stop, string> = {
  auxin: "max-wide:left-[17%] max-wide:top-[50px] wide:left-[54vw] wide:top-[33.4rem]",
  services: "max-wide:left-[54%] max-wide:top-[104px] wide:left-[65.5vw] wide:top-[37rem]",
  logs: "max-wide:left-[66%] max-wide:top-[196px] wide:left-[81vw] wide:top-[43rem]",
  trace: "max-wide:left-[38%] max-wide:top-[256px] wide:left-[69vw] wide:top-[46.6rem]",
  flow: "max-wide:left-[15%] max-wide:top-[318px] wide:left-[53vw] wide:top-[48.6rem]",
};
/** Their lettering keeps out of the way of the lines, which come in from the left and leave to the right. */
const BESIDE = new Set<Stop>(["auxin", "logs"]);

/** The first screen: what is planned, said twice, and a sketch of it that can be asked. */
export function Ask() {
  const stage = useRef<HTMLDivElement>(null);
  const ways = useWays(stage, WAYS);
  const reduce = useReducedMotion() ?? false;
  const [asked, setAsked] = useState(0);
  /** How many of its stops the request has reached; one more than there are when it has been answered. */
  const [reached, setReached] = useState(0);
  const head = useRef<SVGGElement>(null);
  const trail = useRef<SVGPathElement>(null);
  const run = useRef(0);

  const way = ways?.[asked];
  const latest = useRef(way);
  useEffect(() => {
    latest.current = way;
  }, [way]);

  const send = useCallback(
    (n: number) => {
      cancelAnimationFrame(run.current);
      const stops = QUESTIONS[n].way;
      setAsked(n);
      setReached(reduce ? stops.length + 1 : 0);
      if (reduce) return;
      let come = 0;
      let next = 0;
      let rest = 260;
      let last = performance.now();
      const step = (now: number) => {
        run.current = requestAnimationFrame(step);
        const dt = Math.min(50, now - last);
        last = now;
        const w = latest.current;
        if (!w) return;
        if (rest > 0) rest -= dt;
        else come += (SPEED * dt) / 1000;
        const goal = next < stops.length ? w.at[stops[next].at] : w.route.total;
        if (come >= goal) {
          come = goal;
          next++;
          rest = STAY;
          setReached(next);
          if (next > stops.length) cancelAnimationFrame(run.current);
        }
        const [x, y] = pointAt(w.route, come);
        head.current?.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
        if (trail.current) trail.current.style.strokeDashoffset = String(w.route.total - come);
      };
      run.current = requestAnimationFrame(step);
    },
    [reduce],
  );

  // The first question asks itself, once the page has settled.
  const ready = !!ways;
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => send(0), reduce ? 0 : 900);
    return () => {
      clearTimeout(t);
      cancelAnimationFrame(run.current);
    };
  }, [ready, reduce, send]);

  const question = QUESTIONS[asked];
  const answered = reached > question.way.length;
  return (
    <section aria-labelledby="mcp-title" className="relative wide:min-h-[58rem]">
      <div className="px-5 pt-[7.2rem] md:px-[5vw] wide:pt-[9.6rem]">
        <div data-land="left" data-land-narrow="full" className="land relative max-w-[35rem] wide:w-[41vw]">
          <h1 id="mcp-title" className="display text-[clamp(2.7rem,11.4vw,4.6rem)] wide:text-[clamp(3.6rem,5.3vw,5.4rem)]">
            Ask your stack. <span className="block">Planned, not built yet.</span>
          </h1>
          <p className="mt-6 text-[1.0625rem] leading-normal text-pretty wide:text-[1.1875rem]">
            The plan is an MCP server: a way for an AI assistant, such as Claude or the agent in your editor, to ask Auxin what your services are doing.{" "}
            <strong className="font-[640]">It does not exist yet, and there is no date for it.</strong>
          </p>
          <Button asChild variant="inkOutline" size="page" className="mt-6">
            <a href="#today">
              What works today <ArrowDown />
            </a>
          </Button>
        </div>
      </div>

      <div ref={stage} className="max-wide:relative max-wide:mt-32 max-wide:pb-[24rem] wide:absolute wide:inset-0 wide:pointer-events-none">
        {ways && way && (
          <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" fill="none" aria-hidden="true">
            {ways.map((w, i) => (
              <path
                key={i}
                d={line(w.route.pts)}
                stroke="var(--color-paper)"
                strokeOpacity={i !== asked ? 0.3 : reduce ? 1 : 0.6}
                strokeWidth="1.5"
                strokeDasharray="7 6"
              />
            ))}
            {!reduce && (
              <>
                {/* The way stays dashed where the request has been: it is still only planned. */}
                <mask id="mcp-come" maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
                  <path
                    key={asked}
                    ref={trail}
                    d={line(way.route.pts)}
                    pathLength={way.route.total}
                    stroke="white"
                    strokeWidth="6"
                    strokeDasharray={way.route.total + 1}
                    strokeDashoffset={way.route.total}
                  />
                </mask>
                <path d={line(way.route.pts)} stroke="var(--color-paper)" strokeWidth="2.5" strokeDasharray="7 6" mask="url(#mcp-come)" />
                <g ref={head} style={{ opacity: answered ? 0 : 1, transition: "opacity .3s" }}>
                  <Head />
                </g>
              </>
            )}
          </svg>
        )}
        <div
          data-land="island"
          data-land-narrow="island"
          className="land pointer-events-auto relative mx-auto w-[17.6rem] sm:w-[24rem] wide:absolute wide:top-[9.4rem] wide:right-[7.6vw] wide:w-[23rem]"
        >
          <p className="moves text-[15px] text-ink-2">A sketch on sample data. Ask your assistant:</p>
          <div className="mt-2 -ml-3 flex flex-col items-start gap-0.5">
            {QUESTIONS.map((q, i) => (
              <Button
                key={q.ask}
                variant="ghost"
                aria-pressed={i === asked}
                onClick={() => send(i)}
                className="stands h-10 rounded-[4px] px-3 text-[1rem] hover:bg-paper-2 aria-pressed:bg-ink aria-pressed:text-paper"
              >
                {q.ask}
              </Button>
            ))}
          </div>
          <p className="mt-3 min-h-[7.6rem] text-[1rem] leading-[1.5] text-pretty sm:min-h-[6rem]" aria-live="polite">
            {answered ? <span className="reading block">{whole(question.answer)}</span> : <span className="moves text-ink-2">Asking Auxin</span>}
          </p>
          <span data-at="out" className="absolute bottom-0 left-[8%] wide:bottom-[14%] wide:left-0" />
          <span data-at="in" className="absolute right-[3%] bottom-[6%] wide:right-[14%]" />
        </div>
        <ul className="water max-wide:absolute max-wide:inset-x-0 max-wide:bottom-0 max-wide:h-[23rem]" aria-label="Where the question would go">
          {(Object.keys(STOPS) as Stop[]).map((id) => {
            const n = question.way.findIndex((w) => w.at === id);
            const on = n >= 0 && reached > n;
            return (
              <li key={id} data-at={id} className={cn("absolute size-0", AT[id])}>
                <Ring planned state={on ? "lit" : "still"} hit={on ? 1 : 0} className="absolute -top-[30px] -left-[30px]" />
                <p data-keep className={cn("absolute w-[9.5rem] leading-tight", BESIDE.has(id) ? "top-[-11px] left-[20px]" : "top-[17px] left-[-9px]")}>
                  <span className="stands block text-[15.5px]">{STOPS[id]}</span>
                  <span className="block h-[18px] font-mono text-[12.5px] whitespace-nowrap text-fg-2">
                    {on && <span className="reading inline-block">{question.way[n].found}</span>}
                  </span>
                </p>
              </li>
            );
          })}
          <li data-at="bend" className="absolute top-[110px] left-[86%] size-0 wide:hidden" aria-hidden />
        </ul>
      </div>
    </section>
  );
}
