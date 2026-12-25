import { useLayoutEffect, useRef, useState } from "react";
import { Play, Square } from "lucide-react";
import type { Pt } from "@/chart/geo";
import { Ring } from "@/components/Ring";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Demo } from "./useDemo";

/** The real app, live, on its sample services. */
export function AppSection({ demo }: { demo: Demo }) {
  const { running, tell, view, frame, settled } = demo;
  return (
    <section
      id="app"
      aria-labelledby="app-title"
      className="pt-24 pr-3 pl-[2.9rem] sm:pl-20 wide:scroll-mt-[-5rem] wide:pt-[12.5rem] wide:pr-[5vw] wide:pl-[19vw]"
    >
      <div data-land="right" data-moor="" className="land">
        <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-5">
          <div>
            <h2 id="app-title" className="display max-w-[17ch] text-[clamp(2rem,4.1vw,3.6rem)]">
              This is the real app, on sample services
            </h2>
            <p className="mt-4 max-w-[34rem] text-[1.0625rem] leading-normal">Start the stack and read every log side by side. Nothing here is a video.</p>
          </div>
          <Button
            onClick={() => tell(running ? "stop" : "start")}
            className="stands h-12 gap-2.5 rounded-[4px] bg-ink px-5 text-[1rem] text-paper hover:bg-surface-3"
          >
            {running ? <Square className="fill-current" /> : <Play className="fill-current" />}
            {running ? "Stop the stack" : "Start the stack"}
          </Button>
        </div>
        <div ref={view} className="mt-8">
          <AppFrame frame={frame} settled={settled} />
        </div>
      </div>
    </section>
  );
}

/** Auxin itself, moored to the page's line beside its window. */
export function Mooring({ at, running }: { at: Pt; running: boolean }) {
  return (
    <div className="water pointer-events-none absolute z-10 hidden wide:block" style={{ left: at[0], top: at[1] }}>
      <Ring state={running ? "lit" : "still"} color="var(--color-ok)" hit={running ? 1 : 0} className="absolute -top-[30px] -left-[30px]" />
      <p className="stands absolute -top-[18px] left-[16px] text-[14px] leading-[1.25]">
        Auxin, <br />
        {running ? "running" : "stopped"}
      </p>
    </div>
  );
}

/** The app needs 420 px. On a phone it is drawn at that width and made smaller, instead of being cut. */
const APP_WIDTH = 420;
function AppFrame({ frame, settled }: Pick<Demo, "frame" | "settled">) {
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
    <div ref={box} className="h-[440px] overflow-hidden rounded-[8px] bg-bg sm:h-[560px] wide:h-[620px]">
      <iframe
        ref={frame}
        src="/demo/index.html?embed"
        title="Auxin, running on sample services"
        inert={!settled}
        className={cn("block origin-top-left", !settled && "pointer-events-none invisible fixed top-0 left-0")}
        style={{ width: scale < 1 ? APP_WIDTH : "100%", height: `${100 / scale}%`, transform: scale < 1 ? `scale(${scale})` : undefined }}
      />
    </div>
  );
}
