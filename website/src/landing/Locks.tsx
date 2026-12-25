import type { ReactNode } from "react";
import { Play, Square } from "lucide-react";
import { Link } from "react-router";
import type { Lock } from "@/chart/landing";
import { Way } from "@/components/Way";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Group } from "./useGroup";

/** A sample group, with the app's own words for its rules (src/components/StartOrder.tsx) and for what it waits for (src/state/ports.ts). */
const SERVICES: { name: string; rule: string; value: string; waits: string; log: [string, string] }[] = [
  {
    name: "postgres",
    rule: "port is open",
    value: "5432",
    waits: "Waiting for port 5432.",
    log: ["starting PostgreSQL", "listening on port 5432"],
  },
  {
    name: "orders-service",
    rule: "log says",
    value: "startup complete",
    waits: 'Waiting for its log to say "startup complete".',
    log: ["Waiting for application startup.", "Application startup complete."],
  },
  { name: "web", rule: "automatic", value: "port 3000", waits: "Waiting for port 3000.", log: ["> vite", "Local: http://localhost:3000/"] },
];
type State = "stopped" | "starting" | "running";
const stateOf = (i: number, { ready, starting }: Pick<Group, "ready" | "starting">): State =>
  i < ready ? "running" : starting && i === ready ? "starting" : "stopped";

/** Starting in order: three gates in a cut of the river. Each one opens when its service is ready, and only then the next one starts. */
export function Locks({ group }: { group: Group }) {
  const { list, ready, starting, start, stop } = group;
  const up = starting || ready > 0;
  return (
    // On a narrow page the margin is wider here than in other sections: the gates need a river.
    <section aria-labelledby="order-title" className="relative pt-28 pr-5 pl-[5.4rem] sm:pl-[6.5rem] wide:h-[742px] wide:pr-0 wide:pl-0">
      {/* As long as the list beside it: the two banks end together, or the line loses the middle of the river. */}
      <div data-land="left" data-apart="" className="land relative wide:absolute wide:top-28 wide:left-[5vw] wide:h-[570px] wide:w-[31.5vw]">
        <h2 id="order-title" className="section-title">
          Nothing starts before what it needs
        </h2>
        <p className="mt-5 max-w-[34rem] text-[1.0625rem] leading-normal">
          Open a group's Start order, choose In order, and each service waits for the one above it. You decide when a service is ready: its port is open, its
          log says what you wait for, some time has passed, or it has finished.
        </p>
        <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-3">
          <Button onClick={up ? stop : start} variant="ink" size="page" className="w-[8.6rem]">
            {up ? <Square className="fill-current" /> : <Play className="fill-current" />}
            {up ? "Stop all" : "Start all"}
          </Button>
          <p role="status" className="min-h-[1.5em] max-sm:w-full text-[15px] text-ink-2">
            {starting ? `Starting ${ready + 1} of 3: waiting for ${SERVICES[ready].name}` : ready ? "All three are running." : "A sample group of three"}
          </p>
        </div>
        <p className="mt-6 max-w-[34rem] text-[15px] leading-normal text-ink-2">
          <code className="text-[13.5px] text-ink">auxin up checkout</code> does the same in a terminal.{" "}
          <Link to="/docs/start-in-order" className="link inline-block text-ink">
            More on starting in order
          </Link>
        </p>
      </div>
      <ol
        ref={list}
        data-land="right"
        data-apart="wide"
        aria-label="The sample group, in its start order"
        className="land relative mt-12 space-y-3 wide:absolute wide:top-28 wide:right-[5vw] wide:left-[calc(37vw+350px)] wide:mt-0 wide:space-y-0"
      >
        {/* Rows as high as their longest state, or the land would be drawn anew while the group starts. */}
        {SERVICES.map((s, i) => (
          <li key={s.name} className="relative min-h-[8.5rem] max-[380px]:min-h-[11.25rem] wide:h-[190px]">
            <span data-lock="" className="absolute top-[26px] -left-[46px] size-0 sm:-left-[58px] wide:-left-[180px]">
              <Way bend />
            </span>
            <Service service={s} state={stateOf(i, group)} />
          </li>
        ))}
      </ol>
    </section>
  );
}

const MARK: Record<State, { text: string; ink: string; mark: ReactNode }> = {
  stopped: { text: "Stopped", ink: "text-ink-2", mark: <circle r="4.25" fill="none" stroke="currentColor" strokeWidth="1.5" /> },
  starting: {
    text: "Starting",
    ink: "text-warm-ink",
    mark: <path d="M0-5A5 5 0 0 1 5 0" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" className="eddy" />,
  },
  running: { text: "Running", ink: "text-ok-ink", mark: <circle r="5" fill="currentColor" /> },
};

function Service({ service: s, state }: { service: (typeof SERVICES)[number]; state: State }) {
  const m = MARK[state];
  return (
    <>
      <h3 className="text-[1.5rem] leading-[1.1] font-[640] tracking-[-0.02em] [font-stretch:116%] wide:text-[1.9rem]">{s.name}</h3>
      <p className="mt-2 text-[15.5px]">
        <span className="text-ink-2">Ready when</span> {s.rule} <code className="text-[14px] font-semibold">{s.value}</code>
      </p>
      <p className={cn("mt-2 flex items-start gap-2 text-[15px] leading-[1.4]", m.ink)}>
        <svg width="14" height="14" viewBox="-7 -7 14 14" className="mt-[3.5px] flex-none" aria-hidden="true">
          {m.mark}
        </svg>
        <span>
          <span className="stands">{m.text}</span>
          {state === "starting" && <span className="moves">. {s.waits}</span>}
        </span>
      </p>
      {state !== "stopped" && (
        <p key={state} className="reading mt-1 pl-[22px] font-mono text-[13px] text-ink-2">
          {s.log[state === "running" ? 1 : 0]}
        </p>
      )}
    </>
  );
}

/** The gates themselves, hung between the two shores: a leaf at each, and its beam on the land. They swing upstream. */
export function Gates({ locks, group }: { locks: Lock[]; group: Pick<Group, "ready" | "starting"> }) {
  return (
    <svg className="pointer-events-none absolute top-0 left-0 z-10 size-px overflow-visible" aria-hidden="true">
      {locks.map((g, i) => {
        const state = stateOf(i, group);
        return (
          <g key={i}>
            <Leaf x={g.l} y={g.y} reach={g.x - g.l} state={state} />
            <Leaf x={g.r} y={g.y} reach={g.r - g.x} state={state} mirrored />
          </g>
        );
      })}
    </svg>
  );
}

function Leaf({ x, y, reach, state, mirrored = false }: { x: number; y: number; reach: number; state: State; mirrored?: boolean }) {
  const small = reach < 60;
  const lift = reach * (small ? 0.4 : 0.3);
  const long = Math.hypot(reach, lift);
  const shut = (Math.atan2(lift, reach) * 180) / Math.PI;
  // A small gate has no room for a beam between its post and the text.
  const beam = small ? 0 : 34;
  const thick = small ? 6 : 8;
  const color = state === "starting" ? "var(--color-warm)" : state === "running" ? "var(--color-paper)" : "var(--color-fg-2)";
  return (
    <g transform={`translate(${x.toFixed(1)} ${y.toFixed(1)})${mirrored ? " scale(-1 1)" : ""}`}>
      <g style={{ transform: `rotate(${state === "running" ? -74 : -shut}deg)`, transition: "transform 1.1s cubic-bezier(0.3, 0, 0.2, 1)" }}>
        <rect x={-beam} y={-thick / 2} width={beam} height={thick} fill="var(--color-ink)" />
        <rect x={0} y={-thick / 2 - 2} width={long} height={thick + 4} fill="var(--color-rail)" />
        <rect x={0} y={-thick / 2} width={long - 0.5} height={thick} style={{ fill: color, transition: "fill .3s" }} />
        {!small &&
          Array.from({ length: Math.floor(long / 17) }, (_, k) => (
            <line key={k} x1={(k + 1) * 17} x2={(k + 1) * 17} y1={-thick / 2} y2={thick / 2} stroke="var(--color-rail)" strokeWidth="1.25" />
          ))}
      </g>
      <circle r={small ? 6 : 9} fill="var(--color-ink)" stroke="var(--color-paper)" strokeWidth={small ? 1.5 : 2} />
    </g>
  );
}
