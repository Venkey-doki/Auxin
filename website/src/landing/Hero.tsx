import { useState } from "react";
import { ArrowDown } from "lucide-react";
import { BuildCommands } from "@/components/Commands";
import { Button } from "@/components/ui/button";
import { BUILD, NOTE } from "@/content/site";

/** The first screen's headland. The river beside it is lettered by HeroWater. `data-fold` and `data-hero` belong to this screen alone. */
export function Hero({ onWatch }: { onWatch: () => void }) {
  const [building, setBuilding] = useState(false);
  return (
    <section
      data-fold=""
      className="pointer-events-auto relative min-h-[max(100svh,44rem)] cursor-crosshair px-5 pt-[6.6rem] pb-[44.5rem] md:px-[5vw] wide:pt-[clamp(6.7rem,15.4svh,8.7rem)] wide:pb-[6.6rem]"
    >
      <div data-hero="" className="land w-fit max-w-[20.6rem] cursor-auto sm:max-w-[34rem] wide:max-w-[43rem]">
        <h1 className="display text-[clamp(2.7rem,11.6vw,4.6rem)] text-wrap! wide:text-[clamp(3.6rem,min(5.95vw,10.2svh),6rem)]">
          Run the <br />
          whole stack. <br />
          Follow every <br />
          request.
        </h1>
        <p className="mt-5 max-w-[35rem] text-[1.0625rem] leading-[1.5] text-pretty wide:mt-[clamp(1.1rem,3svh,1.75rem)] wide:text-[clamp(1.0625rem,2.1svh,1.1875rem)]">
          Point Auxin at the folder that holds your repos. It finds the services, starts them in order, and shows where a request went and how long each step
          took: through APIs, queues, workers and model calls.
        </p>
        <div className="mt-6 min-h-[7.5rem] wide:mt-[clamp(1.1rem,3svh,1.75rem)] wide:min-h-[5.9rem]">
          {building ? (
            <BuildCommands low onClose={() => setBuilding(false)} className="reading w-0 min-w-full" />
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => setBuilding(true)} className="stands h-12 rounded-[4px] bg-ink px-4 text-[1rem] text-paper hover:bg-surface-3 sm:px-5">
                  {BUILD}
                </Button>
                <Button
                  onClick={onWatch}
                  variant="outline"
                  className="stands h-12 gap-1.5 rounded-[4px] border-[1.5px] border-ink bg-transparent px-3 text-[1rem] text-ink hover:bg-ink hover:text-paper sm:px-4"
                >
                  Watch it run
                  <ArrowDown />
                </Button>
              </div>
              <p className="mt-4 text-[0.9375rem] text-ink-2 wide:mt-3">{NOTE}</p>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
