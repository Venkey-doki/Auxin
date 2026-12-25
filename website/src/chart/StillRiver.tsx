import { useEffect, useMemo, useRef } from "react";
import { useReducedMotion } from "motion/react";
import type { Chart, Stream } from "./chart";
import { Drawing } from "./Drawing";
import { line, pointAt, type Pt } from "./geo";
import { Light } from "./Light";
import type { Line } from "./page";
import { reach, type Anchor, type Progress } from "./progress";

/** Still water: the current is only drawn, and nothing runs. Near the pointer the drawn lines catch some light. */
export function StillRiver({ chart, line: way, anchors, progress }: { chart: Chart; line?: Line; anchors?: Anchor[]; progress?: Progress }) {
  const drawing = useMemo(() => {
    const shade = (q: number) => chart.streams.map((s) => stretches(s, q)).join("");
    return (
      <Drawing chart={chart} rim="none">
        {[1, 2, 3, 4, 5].map((q) => (
          <path key={q} d={shade(q)} fill="none" stroke="var(--color-fg)" strokeOpacity={0.036 * q} />
        ))}
      </Drawing>
    );
  }, [chart]);
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      {drawing}
      <Light chart={chart} />
      {way && anchors && progress && <Trace chart={chart} way={way} anchors={anchors} progress={progress} />}
    </div>
  );
}
function stretches(s: Stream, q: number) {
  let d = "";
  let pen = false;
  for (let i = 0; i < s.n; i++) {
    if (s.a[i] === q) {
      if (!pen) d += `M${s.x[Math.max(0, i - 1)].toFixed(1)} ${s.y[Math.max(0, i - 1)].toFixed(1)}`;
      d += `L${s.x[i].toFixed(1)} ${s.y[i].toFixed(1)}`;
    }
    pen = s.a[i] === q;
  }
  return d;
}

/** The request's line on an inner page. It comes as far as the reader has, and moves only while it catches up. */
function Trace({ chart, way, anchors, progress }: { chart: Chart; way: Line; anchors: Anchor[]; progress: Progress }) {
  const svg = useRef<SVGSVGElement>(null);
  const come = useRef(0);
  const reduce = useReducedMotion() ?? false;

  useEffect(() => {
    const lines = [...svg.current!.querySelectorAll<SVGPathElement>("[data-from]")].map((el) => ({ el, from: +el.dataset.from!, to: +el.dataset.to! }));
    const head = svg.current!.querySelector<SVGGElement>("[data-head]");
    const show = (s: number) => {
      come.current = s;
      for (const { el, from, to } of lines) el.style.strokeDashoffset = String(Math.max(0, to - Math.max(from, s)));
      const [x, y] = pointAt(way, s);
      head?.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
      progress.set(s);
    };
    if (reduce) return show(way.total);
    let raf = 0;
    let last = 0;
    const step = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const left = reach(anchors, way.total, innerHeight) - come.current;
      if (Math.abs(left) < 0.6) {
        show(come.current + left);
        raf = 0;
        return;
      }
      const most = 4200 * dt;
      show(come.current + Math.max(-most, Math.min(most, left * (1 - Math.exp(-dt * 7)))));
      raf = requestAnimationFrame(step);
    };
    const wake = () => {
      if (raf) return;
      last = performance.now();
      raf = requestAnimationFrame(step);
    };
    show(Math.min(come.current, way.total));
    wake();
    addEventListener("scroll", wake, { passive: true });
    addEventListener("resize", wake);
    return () => {
      cancelAnimationFrame(raf);
      removeEventListener("scroll", wake);
      removeEventListener("resize", wake);
    };
  }, [way, anchors, progress, reduce]);

  const drawn = useMemo(() => {
    const part = (from: number, to: number): Pt[] => [pointAt(way, from), ...way.pts.filter((_, i) => way.len[i] > from && way.len[i] < to), pointAt(way, to)];
    const traced = (d: string, from: number, to: number, ink: string) => (
      <path
        key={from}
        d={d}
        pathLength={to - from}
        data-from={from}
        data-to={to}
        stroke={ink}
        strokeOpacity={0.9}
        strokeWidth={1.75}
        strokeDasharray={to - from + 1}
        strokeDashoffset={to - from}
      />
    );
    const whole = line(way.pts);
    return (
      <>
        <path d={whole} stroke="var(--color-paper)" strokeOpacity={0.36} strokeWidth={1.25} />
        {traced(whole, 0, way.total, "var(--color-paper)")}
        {/* Over land the line is drawn in ink. */}
        {way.dry
          .filter(([a, b]) => b - a > 1)
          .map(([a, b]) => (
            <g key={a}>
              <path d={line(part(a, b))} stroke="var(--color-ink)" strokeOpacity={0.36} strokeWidth={1.25} />
              {traced(line(part(a, b)), a, b, "var(--color-ink)")}
            </g>
          ))}
      </>
    );
  }, [way]);

  // Its own layer, so that a longer line never asks for the land and the water to be painted again.
  return (
    <svg ref={svg} width={chart.W} height={chart.H} fill="none" strokeLinejoin="round" className="absolute top-0 left-0 will-change-transform">
      {drawn}
      {!reduce && (
        <g data-head="">
          <circle r="8.5" fill="var(--color-rail)" />
          <circle r="5.5" fill="var(--color-ok)" />
        </g>
      )}
    </svg>
  );
}
