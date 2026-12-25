import { useMemo, useRef, useState, type RefObject } from "react";
import type { Events } from "@/chart/engine";
import type { Gauge, World } from "@/chart/landing";
import type { Progress } from "@/chart/progress";
import { Ring } from "@/components/Ring";
import { Button } from "@/components/ui/button";
import { HOPS, TOTAL_MS, WAIT } from "@/content/request";
import { cn } from "@/lib/utils";

/** Where the one request is, as the river tells it. */
export function useRequest(progress: Progress) {
  /** When each gauge was passed. */
  const [passed, setPassed] = useState<Record<string, number>>({});
  const [waiting, setWaiting] = useState(false);
  const [phase, setPhase] = useState<"idle" | "travelling" | "done">("idle");
  // Both clocks change on every frame, so they are written straight to the page.
  const time = useRef<HTMLSpanElement>(null);
  const waited = useRef<HTMLSpanElement>(null);
  const events = useMemo((): Events => {
    const clock = (ms: number) => {
      if (time.current) time.current.textContent = String(Math.round(ms));
      if (waited.current) waited.current.textContent = String(Math.max(0, Math.round(ms) - WAIT.from));
    };
    return {
      start: () => {
        setPassed({});
        setWaiting(false);
        setPhase("travelling");
        clock(0);
      },
      pass: (id) => setPassed((p) => ({ ...p, [id]: Date.now() })),
      wait: setWaiting,
      time: clock,
      done: () => {
        setPhase("done");
        clock(TOTAL_MS);
      },
      main: progress.set,
    };
  }, [progress]);
  return { passed, waiting, phase, time, waited, events };
}

/** Everything lettered on the first screen's water: the gauges, the queue, the island with the request's clock. */
export function HeroWater({
  hero,
  request: { passed, waiting, phase, time, waited },
  reduce,
  onSend,
  sent,
}: {
  hero: World["hero"];
  request: Omit<ReturnType<typeof useRequest>, "events">;
  reduce: boolean;
  onSend: () => void;
  /** Someone has sent a request: the answer to a press, for a reader who has asked for no movement. */
  sent: boolean;
}) {
  return (
    <div className="water pointer-events-none absolute inset-0 z-10">
      <PoolMark {...hero.pool} waiting={waiting} />
      <ul aria-label="Services on the way of the sample request">
        {hero.gauges.map((g) => (
          <GaugeMark key={g.id} gauge={g} hit={passed[g.id]} waited={g.id === "queue" && waiting ? waited : undefined} />
        ))}
      </ul>
      <p
        className={cn(
          "moves absolute text-[17px] leading-[1.3] max-wide:w-[8rem] max-wide:text-[15px]",
          hero.hint.align === "end" && "-translate-x-full text-right whitespace-nowrap",
        )}
        style={{ left: hero.hint.x, top: hero.hint.y }}
        aria-live={reduce ? "polite" : undefined}
      >
        {reduce && sent && phase === "done" ? (
          <>
            Sent. Answered in <br className="max-wide:hidden" />
            {TOTAL_MS} ms (sample)
          </>
        ) : (
          <>
            <span className="max-wide:hidden">Click anywhere on the water</span>
            <span className="wide:hidden">Tap the water</span> <br className="max-wide:hidden" />
            to send a request
          </>
        )}
      </p>
      <div
        className="land pointer-events-auto absolute w-[176px] -translate-x-1/2 -translate-y-1/2 text-center max-wide:w-[136px]"
        style={{ left: hero.island.x, top: hero.island.y }}
      >
        <p className="moves text-[15px] text-ink max-wide:text-[14px]">Sample request</p>
        <p className="font-mono text-[12.5px] text-ink-2">POST /orders</p>
        <p className="nums mt-1 text-[3.1rem] leading-[1.05] font-[660] tracking-[-0.03em] [font-stretch:120%] max-wide:text-[2.4rem]" aria-hidden>
          <span ref={time}>0</span>
          <span className="ml-1 text-[1.05rem] tracking-normal">ms</span>
        </p>
        <p className="sr-only" aria-live="polite">
          {phase === "done" ? `Sample request, ${TOTAL_MS} ms` : ""}
        </p>
        <Button onClick={onSend} className="stands mt-2 h-10 rounded-[4px] bg-ink px-3.5 text-[14px] text-paper hover:bg-surface-3">
          Send a request
        </Button>
      </div>
    </div>
  );
}

function GaugeMark({ gauge: g, hit, waited }: { gauge: Gauge; hit?: number; waited?: RefObject<HTMLSpanElement | null> }) {
  const hop = HOPS.find((h) => h.id === g.id)!;
  return (
    <li>
      {g.id !== "queue" && (
        <span className="absolute" style={{ left: g.x, top: g.y }}>
          <Ring state={hit ? "lit" : "still"} color={hop.color} hit={hit} className="absolute -top-[30px] -left-[30px]" />
        </span>
      )}
      <p
        className={cn(
          "absolute leading-tight whitespace-nowrap",
          g.text.align === "center" && "-translate-x-1/2 text-center",
          g.text.align === "end" && "-translate-x-full text-right",
        )}
        style={{ left: g.text.x, top: g.text.y }}
      >
        <span className="stands block text-[15px] max-wide:text-[13.5px]">{hop.service}</span>
        {waited ? (
          <span className="moves nums block h-[18px] text-[14.5px] text-warm">
            waiting <span ref={waited}>0</span> ms
          </span>
        ) : (
          <span key={hit ?? 0} className={cn("nums block h-[18px] font-mono text-[12.5px] text-fg-2", hit && "reading")}>
            {hit ? `${hop.took} ms` : ""}
          </span>
        )}
      </p>
    </li>
  );
}

/** The queue is a pool: still rings, amber only while a message waits in it. */
function PoolMark({ x, y, r, waiting }: { x: number; y: number; r: number; waiting: boolean }) {
  const blob = (k: number) => {
    const p = [1, 0.93, 0.98, 1.05, 1.02, 0.94, 0.97, 1.04].map((f, i) => {
      const a = (i / 8) * Math.PI * 2 + 0.3;
      return [Math.cos(a) * r * k * f, Math.sin(a) * r * k * f * 0.8];
    });
    const m = (i: number) => {
      const [a, b] = [p[i % 8], p[(i + 1) % 8]];
      return `${(a[0] + b[0]) / 2} ${(a[1] + b[1]) / 2}`;
    };
    return `M${m(0)}${p.map((_, i) => `Q${p[(i + 1) % 8][0]} ${p[(i + 1) % 8][1]} ${m(i + 1)}`).join("")}Z`;
  };
  return (
    <svg className="absolute overflow-visible" style={{ left: x, top: y }} width="1" height="1" aria-hidden="true">
      {[1, 0.74, 0.47].map((k, i) => (
        <path
          key={k}
          d={blob(k)}
          fill={i ? "none" : "var(--color-rail)"}
          stroke={waiting ? "var(--color-warm)" : "var(--color-fg-2)"}
          strokeOpacity={[1, 0.7, 0.45][i]}
          strokeWidth={1.5 - i * 0.25}
          style={{ transition: "stroke .35s" }}
        />
      ))}
      {waiting && <circle r="4.5" cx={r * 0.3} fill="var(--color-warm)" className="eddy" />}
    </svg>
  );
}
