import { useContext, useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Link } from "react-router";
import type { World } from "@/chart/landing";
import { WaterContext } from "@/chart/water";
import { Ring } from "@/components/Ring";
import { ANSWER_MS, HOPS, TOTAL_MS, WAIT, type Hop } from "@/content/request";
import { cn } from "@/lib/utils";

/** Rows of the upright journey: seven steps, and the wait before the message is picked up. */
const ROWS: (Hop & { wait?: boolean })[] = HOPS.flatMap((h) => (h.waited ? [{ ...h, id: "wait", at: WAIT.from, took: WAIT.ms, wait: true }, h] : [h]));
/** Px. The classes of the marks in Journey say the same: the middle of the straight river, half its width, and one row on a narrow page. */
const AXIS = 426;
const BANK = 66;
const ROW = 66;

/** Calls that a service makes on the side stand beside the request's own line. */
const ASIDE = new Set(["auth", "redis", "model"]);

/** The part of a bar that the request has been through. `--now` is its time in ms. */
const through = (at: number, took: number): CSSProperties => ({ clipPath: `inset(0 calc(100% - clamp(0, (var(--now) - ${at}) / ${took}, 1) * 100%) 0 0)` });

/** What the river says about its straight stretch. */
interface Scale {
  /** It stands upright on a narrow page. */
  upright: boolean;
  /** Px for one ms along the straight river. */
  ms: number;
  /** The middle of the upright river, from the land's left edge. */
  x: number;
}
/** The time the request has reached, from the part of the straight river it has come through. */
const timeAt = (upright: boolean, part: number) => {
  if (!upright) return part * TOTAL_MS;
  if (part < 0) return -1;
  const row = part * ROWS.length;
  const i = Math.min(ROWS.length - 1, Math.floor(row));
  const [from, to] = [ROWS[i].at, ROWS[i + 1]?.at ?? TOTAL_MS];
  return from + (to - from) * Math.min(1, row - i);
};

/**
 * The sample request, surveyed: the river pulled straight, each step standing in it at its true time.
 *
 * Its marks: `data-strait` is the straight river itself. On a wide page it crosses from the land on the right to the land on the left,
 * so what follows this section stands on the left bank, or 200 px below it.
 */
export function Journey({ strait }: { strait?: World["strait"] }) {
  const { progress } = useContext(WaterContext);
  const band = useRef<HTMLElement>(null);
  const clock = useRef<HTMLSpanElement>(null);
  /** How many steps the request has reached. The time itself goes straight to the page, without drawing it again. */
  const [reached, setReached] = useState(0);
  useEffect(() => {
    if (!strait) return;
    return progress.listen((s) => {
      const now = Math.max(-1, Math.min(TOTAL_MS, timeAt(strait.upright, (s - strait.from) / (strait.to - strait.from))));
      band.current!.style.setProperty("--now", now.toFixed(1));
      if (clock.current) clock.current.textContent = String(Math.max(0, Math.round(now)));
      setReached(now >= TOTAL_MS ? ROWS.length + 1 : ROWS.filter((r) => r.at <= now).length);
    });
  }, [strait, progress]);
  const scale = strait && { upright: strait.upright, ms: (strait.box.r - strait.box.l) / TOTAL_MS, x: strait.axis - strait.box.l };
  return (
    <section
      ref={band}
      className="pt-24 pr-5 pl-[2.9rem] sm:pl-20 wide:pt-[17rem] wide:pr-0 wide:pl-[19vw]"
      style={{ "--now": -1 } as CSSProperties}
      aria-labelledby="journey-title"
    >
      <div data-land="right" className="land wide:pr-[5vw]">
        <h2 id="journey-title" className="section-title">
          One sample request and its email, {TOTAL_MS} ms
        </h2>
        <p className="mt-4 max-w-[38rem] text-[1.0625rem] leading-normal">
          The river, pulled straight. Each step stands where the request reached it, and the bar shows how long it took. The caller has its answer after{" "}
          {ANSWER_MS} ms, and the work behind it goes on. Agents, their tools and their model calls are steps too: here an agent in email-worker asks
          gpt-4o-mini, with its tokens in and out.
        </p>
        <p className="mt-3 max-w-[38rem] text-[15px] leading-normal text-ink-2">
          Services that send OpenTelemetry traces show all of this. For the others, Auxin matches their log lines.{" "}
          <Link to="/docs/opentelemetry" className="link inline-block text-ink">
            How to send traces
          </Link>
        </p>
      </div>
      <div className="land relative mt-9 h-[594px] wide:mt-14 wide:h-[544px]">
        <div data-land="right" className="absolute inset-0 wide:bottom-[184px]" aria-hidden />
        <div
          data-strait=""
          className="absolute inset-x-0 top-[10px] h-[528px] wide:top-[360px] wide:right-[calc(max(128px,9.5vw)+46px)] wide:h-[132px]"
          aria-hidden
        >
          {/* Slack water: nothing flows where the request waits. */}
          <div
            data-keep
            className="absolute inset-y-0 max-wide:hidden"
            style={{ left: `${(WAIT.from / TOTAL_MS) * 100}%`, width: `${(WAIT.ms / TOTAL_MS) * 100}%` }}
          />
        </div>
        <div data-land="left" className="absolute top-[492px] bottom-0 left-0 max-wide:hidden wide:right-[calc(max(128px,9.5vw)+64px)]" aria-hidden />
        {scale && (scale.upright ? <Upright j={scale} reached={reached} /> : <Straight j={scale} reached={reached} clock={clock} />)}
      </div>
    </section>
  );
}

function Bar({ at, took, color, className, style }: { at: number; took: number; color: string; className?: string; style: CSSProperties }) {
  return (
    <span className={cn("absolute block min-w-[3px] bg-paper-2 outline-1 -outline-offset-1 outline-paper-line", className)} style={style} aria-hidden>
      <span className="absolute inset-0 bg-ink" style={through(at, took)} />
      <span className="absolute inset-y-0 left-0 w-[3px]" style={{ background: color }} />
    </span>
  );
}

/** A wide page: the survey on the land, and below it the river with one time scale for both. */
function Straight({ j, reached, clock }: { j: Scale; reached: number; clock: RefObject<HTMLSpanElement | null> }) {
  const px = (ms: number) => ms * j.ms;
  const axis = AXIS;
  const STEP = 44;
  const top = (i: number) => axis - BANK - 30 - (HOPS.length - i) * STEP;
  const deep = (id: string) => axis - (ASIDE.has(id) ? 27 : 0);
  const at = (id: string) => ROWS.findIndex((r) => r.id === id);
  const here = ROWS[Math.min(ROWS.length, reached) - 1];
  const text = [px(WAIT.from) + 14, px(WAIT.to) - 14];
  return (
    <>
      <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true">
        {HOPS.map((h, i) => (
          <g key={h.id}>
            <line x1={px(h.at)} x2={px(h.at)} y1={top(i) + 3} y2={axis - BANK} stroke="var(--color-ink)" />
            <line x1={px(h.at)} x2={px(h.at)} y1={axis - BANK} y2={deep(h.id)} stroke="var(--color-fg-2)" />
          </g>
        ))}
        <Slack x0={text[0]} x1={text[1]} y={axis} on={here?.wait ?? false} />
        {HOPS.map((h) => {
          const lit = reached > at(h.id);
          return (
            <g key={h.id} transform={`translate(${px(h.at)} ${deep(h.id)})`}>
              <circle r="7" fill="var(--color-rail)" stroke={lit ? h.color : "var(--color-fg-2)"} strokeWidth={lit ? 2.5 : 1.5} />
              <circle r="2.5" fill={lit ? "var(--color-paper)" : "var(--color-fg-3)"} />
            </g>
          );
        })}
        {Array.from({ length: 10 }, (_, i) => i * 100).map((t) => (
          <line key={t} x1={px(t)} x2={px(t)} y1={axis + BANK + 10} y2={axis + BANK + (t % 200 ? 16 : 20)} stroke="var(--color-ink)" />
        ))}
        <line x1={px(TOTAL_MS)} x2={px(TOTAL_MS)} y1={axis - 14} y2={axis + 14} stroke="var(--color-paper)" strokeWidth="2" />
        <line x1={px(TOTAL_MS)} x2={px(TOTAL_MS)} y1={axis + BANK + 10} y2={axis + BANK + 20} stroke="var(--color-ink)" strokeWidth="2" />
      </svg>
      <ol aria-label="The sample request, step by step">
        {HOPS.map((h, i) => (
          <li key={h.id}>
            <p className="absolute flex items-baseline gap-2.5 whitespace-nowrap" style={{ left: px(h.at) + 9, top: top(i) }}>
              <span className="stands text-[15.5px]">{h.service}</span>
              <span className="text-[15px] text-ink-2">{h.did}</span>
              <span className="nums font-mono text-[13px]">{h.took} ms</span>
              {h.tokens && <span className="nums font-mono text-[13px] text-ink-2">{h.tokens}</span>}
            </p>
            <Bar at={h.at} took={h.took} color={h.color} className="h-2" style={{ left: px(h.at), top: top(i) + 25, width: h.took * j.ms }} />
          </li>
        ))}
      </ol>
      <p className="moves absolute -translate-x-1/2 text-[18px] whitespace-nowrap text-warm" style={{ left: (text[0] + text[1]) / 2, top: axis - 43 }}>
        waits {WAIT.ms} ms
      </p>
      {[0, 200, 400, 600, 800, TOTAL_MS].map((t) => (
        <span
          key={t}
          className={cn("nums absolute -translate-x-1/2 font-mono text-[13px] whitespace-nowrap", t === TOTAL_MS ? "text-ink" : "text-ink-2")}
          style={{ left: px(t), top: axis + BANK + 24 }}
        >
          {t} ms
        </span>
      ))}
      {/* The request's own clock, in the open land above the long steps. */}
      <div className="absolute top-0 text-right" style={{ right: `calc(100% - ${px(TOTAL_MS)}px)` }} aria-hidden>
        <p className="nums text-[clamp(4rem,6.4vw,6rem)] leading-[0.9] font-[660] tracking-[-0.035em] [font-stretch:120%]">
          <span ref={clock}>0</span>
          <span className="ml-2 text-[0.32em] tracking-[-0.02em]">ms</span>
        </p>
        <p className="moves mt-3 text-[16px] text-ink-2">
          {!here ? "The request comes in" : reached > ROWS.length ? "All work done" : here.wait ? "The message waits in emails" : `${here.service} ${here.did}`}
        </p>
      </div>
    </>
  );
}

/** Slack water: flat, short strokes that go nowhere, from bank to bank. */
function Slack({ x0, x1, y, on }: { x0: number; x1: number; y: number; on: boolean }) {
  const middle = (x0 + x1) / 2;
  return (
    <g stroke="var(--color-warm)" strokeWidth="2.25" strokeLinecap="round" style={{ opacity: on ? 1 : 0.8, transition: "opacity .3s" }}>
      {[-56, -45, -34, -23, -12, 12, 23, 34, 45, 56].flatMap((dy, r) => {
        const strokes = [];
        for (let x = x0 + ((r * 13) % 22); x < x1 - 13; x += 26) {
          if (dy > -50 && dy < -15 && x > middle - 80 && x < middle + 64) continue;
          strokes.push(<line key={`${dy} ${x}`} x1={x} x2={x + 13} y1={y + dy} y2={y + dy} strokeOpacity={1 - Math.abs(dy) / 130} />);
        }
        return strokes;
      })}
    </g>
  );
}

/** A narrow page: the river runs down the margin, one row for each step, all bars on one time scale. */
function Upright({ j, reached }: { j: Scale; reached: number }) {
  const part = (ms: number) => `${(ms / TOTAL_MS) * 100}%`;
  return (
    <ol aria-label="The sample request, step by step">
      {ROWS.map((h, i) => {
        const lit = reached > i;
        return (
          <li key={h.id} className="absolute inset-x-0" style={{ top: 10 + i * ROW - 11, height: ROW }}>
            <Gauge x={j.x} state={h.wait && reached === i + 1 ? "waiting" : lit ? "lit" : "still"} color={h.wait ? "var(--color-fg-2)" : h.color} />
            {h.wait ? (
              <>
                <p className="moves text-[15.5px] text-warm-ink">waits {h.took} ms</p>
                <p className="text-[14.5px] text-ink-2">in the queue, until a worker picked it up</p>
                <span
                  className="absolute top-[47px] flex h-2.5 items-center justify-around overflow-hidden rounded-[2px] bg-rail px-1"
                  style={{ left: part(h.at), width: part(h.took) }}
                  aria-hidden
                >
                  {Array.from({ length: 5 }, (_, k) => (
                    <span key={k} className="h-[2px] w-[8px] bg-warm" />
                  ))}
                </span>
              </>
            ) : (
              <>
                <p className="flex items-baseline justify-between gap-3">
                  <span className="stands text-[15.5px]">{h.service}</span>
                  <span className="nums font-mono text-[13px]">{h.took} ms</span>
                </p>
                <p className="flex justify-between gap-3 text-[14.5px] text-ink-2">
                  {h.did}
                  {h.tokens && <span className="nums font-mono text-[13px]">{h.tokens}</span>}
                </p>
                <span className="absolute inset-x-0 top-[50px] h-px bg-paper-line" aria-hidden />
                <Bar at={h.at} took={h.took} color={h.color} className="top-[47px] h-1.5" style={{ left: part(h.at), width: part(h.took) }} />
              </>
            )}
          </li>
        );
      })}
      <li className="absolute inset-x-0 flex items-baseline justify-between" style={{ top: 10 + ROWS.length * ROW - 11 }}>
        <Gauge x={j.x} state={reached > ROWS.length ? "lit" : "still"} color="var(--color-paper)" />
        <span className="stands text-[15.5px]">All work done</span>
        <span className="nums font-mono text-[13px]">{TOTAL_MS} ms</span>
      </li>
    </ol>
  );
}
/** `x` is measured from the land's text, where the list starts: the river runs to the left of it. */
function Gauge({ x, state, color }: { x: number; state: "still" | "lit" | "waiting"; color: string }) {
  return <Ring state={state} color={color} className="absolute -top-[19px]" style={{ left: x - 30 }} />;
}
