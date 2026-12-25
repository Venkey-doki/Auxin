import { useMemo, useRef, useState } from "react";
import type { Events } from "@/chart/engine";
import type { Gauge, World } from "@/chart/landing";
import type { Progress } from "@/chart/progress";
import { Pool } from "@/components/Pool";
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
  /** Holds every <Count>. They change on every frame, so they are written straight to the page. */
  const water = useRef<HTMLDivElement>(null);
  const events = useMemo((): Events => {
    const time = (ms: number) =>
      water.current?.querySelectorAll<HTMLElement>("[data-from]").forEach((el) => {
        el.textContent = String(Math.round(Math.min(+el.dataset.ms!, Math.max(0, ms - +el.dataset.from!))));
      });
    return {
      start: () => {
        setPassed({});
        setWaiting(false);
        setPhase("travelling");
        time(0);
      },
      pass: (id) => setPassed((p) => ({ ...p, [id]: Date.now() })),
      wait: setWaiting,
      time,
      done: () => {
        setPhase("done");
        time(TOTAL_MS);
      },
      main: progress.set,
    };
  }, [progress]);
  return { passed, waiting, phase, water, events };
}

/** Counts `ms` milliseconds from this moment of the request on, with the request's own clock. */
const Count = ({ from, ms }: { from: number; ms: number }) => (
  <span data-from={from} data-ms={ms}>
    0
  </span>
);

/** Everything lettered on the first screen's water: the gauges, the queue, the island with the request's clock. */
export function HeroWater({
  hero,
  request: { passed, waiting, phase, water },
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
    <div ref={water} className="water pointer-events-none absolute inset-0 z-10">
      <span className="absolute" style={{ left: hero.pool.x, top: hero.pool.y }}>
        <Pool r={hero.pool.r} state={waiting ? "waiting" : "still"} />
      </span>
      <ul aria-label="Services on the way of the sample request">
        {hero.gauges.map((g) => (
          <GaugeMark key={g.id} gauge={g} hit={passed[g.id]} waiting={g.id === "queue" && waiting} />
        ))}
      </ul>
      <p
        className={cn(
          "moves absolute text-[17px] leading-[1.3] max-wide:text-[15px] max-beside:w-[8rem]",
          hero.hint.align === "end" && "-translate-x-full text-right whitespace-nowrap",
        )}
        style={{ left: hero.hint.x, top: hero.hint.y }}
      >
        {reduce && sent && phase === "done" ? (
          <>
            Sent. All work done, <br className="max-beside:hidden" />
            {TOTAL_MS} ms (sample)
          </>
        ) : (
          <>
            <span className="max-beside:hidden">Click anywhere on the water</span>
            <span className="beside:hidden">Tap the water</span> <br className="max-beside:hidden" />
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
          <Count from={0} ms={TOTAL_MS} />
          <span className="ml-1 text-[1.05rem] tracking-normal">ms</span>
        </p>
        <p className="sr-only" aria-live="polite">
          {phase === "done" ? `All work done, ${TOTAL_MS} ms (sample)` : ""}
        </p>
        <Button onClick={onSend} variant="ink" className="mt-2 h-10 px-3.5 text-[14px]">
          Send a request
        </Button>
      </div>
    </div>
  );
}

function GaugeMark({ gauge: g, hit, waiting }: { gauge: Gauge; hit?: number; waiting: boolean }) {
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
        <span className={cn("moves nums block h-[18px] text-[14.5px] text-warm", !waiting && "hidden")}>
          waiting <Count from={WAIT.from} ms={WAIT.ms} /> ms
        </span>
        <span className={cn("nums block h-[18px] font-mono text-[12.5px] text-fg-2", hit ? "reading" : "invisible", waiting && "hidden")}>
          <Count from={hop.at} ms={hop.took} /> ms
        </span>
      </p>
    </li>
  );
}
