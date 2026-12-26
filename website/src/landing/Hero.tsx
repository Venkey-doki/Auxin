import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ArrowDown } from "lucide-react";
import { BuildCommands } from "@/components/Commands";
import { Button } from "@/components/ui/button";
import { BUILD, NOTE } from "@/content/site";

/** The first screen's headland. The river beside it is lettered by HeroWater. `data-fold` and `data-hero` belong to this screen alone. */
export function Hero({ onWatch }: { onWatch: () => void }) {
  const [building, setBuilding] = useState(false);
  const actions = useRef<HTMLDivElement>(null);
  // The pressed button goes away: the keyboard moves on to what took its place, the commands or the button to open them again.
  const build = (open: boolean) => {
    flushSync(() => setBuilding(open));
    actions.current!.querySelector<HTMLElement>(open ? "pre" : "button")!.focus({ preventScroll: true });
  };
  return (
    <section
      data-fold=""
      className="pointer-events-auto relative min-h-[max(100svh,44rem)] cursor-crosshair px-5 pt-[6.6rem] pb-[44.5rem] md:px-[5vw] beside:pt-[clamp(6.7rem,15.4svh,8.7rem)] beside:pb-[6.6rem]"
    >
      <div data-hero="" className="land w-fit max-w-[min(34rem,84.5vw)] cursor-auto beside:max-w-[42vw] wide:max-w-[43rem]">
        <h1 className="display text-[clamp(2.7rem,11.6vw,4.6rem)] text-wrap! beside:text-[clamp(3.3rem,min(5.95vw,10.2svh),6rem)]">
          Run the <br />
          whole stack. <br />
          Follow every <br />
          request.
        </h1>
        <p className="mt-5 max-w-[35rem] text-[1.0625rem] leading-[1.5] text-pretty beside:mt-[clamp(1.1rem,3svh,1.75rem)] wide:text-[clamp(1.0625rem,2.1svh,1.1875rem)]">
          Point Auxin at the folder that holds your repos. It finds the services, starts them in order, and shows where a request went and how long each step
          took: through APIs, queues, workers and model calls.
        </p>
        <div
          ref={actions}
          onKeyDown={(e) => building && e.key === "Escape" && build(false)}
          className="mt-6 min-h-[7.5rem] beside:mt-[clamp(1.1rem,3svh,1.75rem)] beside:min-h-[5.9rem]"
        >
          {building ? (
            <BuildCommands onClose={() => build(false)} className="reading w-0 min-w-full [&_pre]:outline-offset-[-3px]!" />
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => build(true)} variant="ink" size="page" className="px-4 sm:px-5">
                  {BUILD}
                </Button>
                <Button onClick={onWatch} variant="inkOutline" size="page" className="gap-1.5 px-3 sm:px-4">
                  Watch it run
                  <ArrowDown />
                </Button>
              </div>
              <p className="mt-4 text-[0.9375rem] text-pretty text-ink-2 beside:mt-3">{NOTE}</p>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
