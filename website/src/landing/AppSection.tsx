import { useLayoutEffect, useRef, useState } from "react";
import { Play, Rows3, Square, Waypoints } from "lucide-react";
import type { Pt } from "@/chart/geo";
import { Ring } from "@/components/Ring";
import { Button } from "@/components/ui/button";
import type { Demo, DemoState } from "./useDemo";

/** The app's own window, live. What runs in it is made up (src/dev/mockBackend.ts in the app's folder). */
export function AppSection({ demo }: { demo: Demo }) {
  const { state, following, tell, view, frame, open } = demo;
  const stopped = state === "stopped";
  return (
    <section
      id="app"
      aria-labelledby="app-title"
      className="pt-24 pr-3 pl-[2.9rem] sm:pl-20 wide:scroll-mt-[-5rem] wide:pt-[12.5rem] wide:pr-[5vw] wide:pl-[19vw]"
    >
      <div data-land="right" data-moor="" className="land">
        <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-5">
          <div>
            <h2 id="app-title" tabIndex={-1} className="section-title max-w-[17ch]">
              The app's real window, on simulated services
            </h2>
            <p className="mt-4 max-w-[34rem] text-[1.0625rem] leading-normal">
              Start the stack and read every log side by side, or follow one order through every service it passes. The window is the real one; the services,
              their logs and the order are made up.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Button variant="ink" size="page" onClick={() => tell(stopped ? "start" : "stop")}>
              {stopped ? <Play className="fill-current" /> : <Square className="fill-current" />}
              {stopped ? "Start the stack" : "Stop the stack"}
            </Button>
            <Button variant="inkOutline" size="page" onClick={() => tell(following ? "logs" : "follow")}>
              {following ? <Rows3 /> : <Waypoints />}
              {following ? "Back to the logs" : "Follow a request"}
            </Button>
          </div>
        </div>
        <div ref={view} className="relative mt-8 scroll-mb-6">
          <a
            href="#find-title"
            onClick={(e) => {
              // The address stays as it is: only the keyboard moves on.
              e.preventDefault();
              document.getElementById("find-title")!.focus();
            }}
            className="stands sr-only rounded-[3px] bg-paper text-ink outline-offset-[-5px]! focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-10 focus:px-5 focus:py-2"
          >
            Skip the app
          </a>
          <AppFrame frame={frame} open={open} />
        </div>
      </div>
    </section>
  );
}

/** Auxin itself, moored to the page's line beside its window. */
export function Mooring({ at, state }: { at: Pt; state: DemoState }) {
  return (
    <div className="water pointer-events-none absolute z-10 hidden wide:block" style={{ left: at[0], top: at[1] }}>
      <Ring
        state={({ stopped: "still", starting: "waiting", running: "lit" } as const)[state]}
        color="var(--color-ok)"
        hit={state === "running" ? 1 : 0}
        className="absolute -top-[30px] -left-[30px]"
      />
      <p className="stands absolute -top-[18px] left-[16px] text-[14px] leading-[1.25]">
        Auxin, <br />
        {state}
      </p>
    </div>
  );
}

/** The app needs 420 px. On a phone it is drawn at that width and made smaller, instead of being cut. */
const APP_WIDTH = 420;
function AppFrame({ frame, open }: Pick<Demo, "frame" | "open">) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const read = () => setScale(Math.min(1, box.current!.clientWidth / APP_WIDTH));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={box} className="h-[440px] overflow-hidden rounded-[8px] bg-bg sm:h-[500px] wide:h-[580px]">
      <iframe
        ref={frame}
        src={open ? "/demo/index.html?embed" : undefined}
        title="Auxin's window, on simulated services"
        className="block origin-top-left"
        style={{ width: scale < 1 ? APP_WIDTH : "100%", height: `${100 / scale}%`, transform: scale < 1 ? `scale(${scale})` : undefined }}
      />
    </div>
  );
}
