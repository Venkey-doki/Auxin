import { useRef, useState, type CSSProperties } from "react";
import { ArrowRight } from "lucide-react";
import { Link } from "react-router";
import { usePassed } from "@/chart/water";
import { ChartPage } from "@/components/ChartPage";
import { Pool } from "@/components/Pool";
import { Ring } from "@/components/Ring";
import { EXAMPLES, examplePath } from "@/content/examples";
import type { Example } from "@/content/examples/types";
import { HEADS } from "@/content/heads";
import { cn } from "@/lib/utils";

/**
 * Where each example stands. The river is narrow at the easy end: the banks move apart from one example to the next, until the last one
 * stands at open water. `gauges` are places in the section from 1200 px on; on a narrower page all of them stand in the river at the left.
 */
const LANDINGS: {
  side: "left" | "right" | "island";
  section: string;
  land: string;
  title: string;
  gauges: { at: string; label: "left" | "right" | "above" }[];
}[] = [
  {
    side: "right",
    section: "wide:-mt-[9.5rem]",
    land: "wide:ml-[62vw] wide:mr-[5vw]",
    title: "text-[clamp(1.85rem,2.9vw,2.6rem)]",
    gauges: [
      { at: "wide:left-[56vw] wide:top-[-29%]", label: "right" },
      { at: "wide:left-[50vw] wide:top-[101%]", label: "left" },
      { at: "wide:left-[29vw] wide:top-[122%]", label: "left" },
    ],
  },
  {
    side: "left",
    section: "wide:pt-[17rem]",
    land: "wide:ml-[5vw] wide:w-[56vw]",
    title: "text-[clamp(2.1rem,4.6vw,4.1rem)]",
    gauges: [
      { at: "wide:left-[74vw] wide:top-[30%]", label: "right" },
      { at: "wide:left-[78vw] wide:top-[58%]", label: "right" },
      { at: "wide:left-[73vw] wide:top-[86%]", label: "right" },
    ],
  },
  {
    side: "right",
    section: "wide:pt-[18rem]",
    land: "wide:ml-[40vw] wide:mr-[5vw]",
    title: "text-[clamp(2.1rem,4.9vw,4.4rem)]",
    gauges: [
      { at: "wide:left-[27vw] wide:top-[26%]", label: "left" },
      { at: "wide:left-[17vw] wide:top-[47%]", label: "right" },
      { at: "wide:left-[24vw] wide:top-[70%]", label: "left" },
      { at: "wide:left-[14vw] wide:top-[93%]", label: "right" },
    ],
  },
  {
    side: "left",
    section: "wide:pt-[18rem]",
    land: "wide:ml-[5vw] wide:w-[44vw]",
    title: "text-[clamp(2rem,4vw,3.6rem)]",
    gauges: [
      { at: "wide:left-[63vw] wide:top-[24%]", label: "above" },
      { at: "wide:left-[77vw] wide:top-[43%]", label: "right" },
      { at: "wide:left-[66vw] wide:top-[66%]", label: "left" },
      { at: "wide:left-[82vw] wide:top-[84%]", label: "right" },
    ],
  },
  {
    side: "island",
    section: "wide:pt-[20rem]",
    land: "wide:ml-[53vw] wide:w-[31vw]",
    title: "text-[clamp(2rem,3.7vw,3.3rem)]",
    gauges: [
      { at: "wide:left-[45vw] wide:top-[30%]", label: "left" },
      { at: "wide:left-[27vw] wide:top-[52%]", label: "left" },
      { at: "wide:left-[38vw] wide:top-[76%]", label: "left" },
      { at: "wide:left-[30vw] wide:top-[99%]", label: "left" },
    ],
  },
  {
    side: "left",
    section: "wide:pt-[17rem]",
    land: "wide:ml-[5vw] wide:w-[31vw]",
    title: "text-[clamp(2rem,3.3vw,2.9rem)]",
    gauges: [
      { at: "wide:left-[56vw] wide:top-[32%]", label: "above" },
      { at: "wide:left-[76vw] wide:top-[46%]", label: "right" },
      { at: "wide:left-[58vw] wide:top-[63%]", label: "left" },
      { at: "wide:left-[82vw] wide:top-[78%]", label: "right" },
      { at: "wide:left-[62vw] wide:top-[97%]", label: "left" },
    ],
  },
];

export function Examples() {
  // Counts how often each example was pointed at, so that its gauges answer every time.
  const [asked, setAsked] = useState<number[]>(EXAMPLES.map(() => 0));
  const ask = (i: number) => setAsked((all) => all.map((n, k) => (k === i ? n + 1 : n)));
  return (
    <ChartPage {...HEADS["/examples"]} end={<span className="moves text-[17px]">Open water: your own stack</span>} className="pb-16 wide:pb-28">
      <div className="relative pt-32 pr-5 pl-[2.9rem] sm:pl-20 wide:px-[5vw] wide:pt-[9.5rem]">
        <div data-land="left" className="land relative wide:max-w-[41vw]">
          <h1 className="display text-[clamp(2.6rem,5.8vw,5.25rem)]">Six worked examples to copy</h1>
          <p className="mt-6 max-w-[33rem] text-[1.1875rem] leading-normal text-pretty">
            Every file, every command, and what Auxin shows at the end. They run from easy to hard, the way the river runs, and the last one builds on the
            third.
          </p>
        </div>
        <p data-keep className="moves water absolute top-[9.6rem] left-[64vw] text-[17px] leading-[1.35] max-wide:hidden">
          Start here,
          <br />
          at the easy end
        </p>
      </div>
      <ol>
        {EXAMPLES.map((e, i) => (
          <Landing key={e.slug} example={e} at={i} asked={asked[i]} onAsk={() => ask(i)} />
        ))}
      </ol>
    </ChartPage>
  );
}

function Landing({ example: e, at, asked, onAsk }: { example: Example; at: number; asked: number; onAsk: () => void }) {
  const { side, section, land, title, gauges } = LANDINGS[at];
  const inside = e.uses.map((u) => u.name).join(", ");
  return (
    <li className={cn("relative pt-20 pr-5 pl-[2.9rem] sm:pl-20 wide:px-0", section)}>
      <div
        data-land={side}
        data-land-narrow={side === "island" ? "right" : undefined}
        data-apart="wide"
        className={cn("land group/landing relative", land)}
        onPointerEnter={onAsk}
      >
        <h2 className={cn("display leading-[1.02]", title)}>
          {/* The whole landing leads to the example. */}
          <Link
            to={examplePath(e)}
            onFocus={onAsk}
            className="underline decoration-transparent decoration-[0.05em] underline-offset-[0.12em] transition-[text-decoration-color] duration-200 after:absolute after:inset-[-1rem] group-hover/landing:decoration-ink"
          >
            {e.title}
          </Link>
        </h2>
        <p className="mt-4 max-w-[35rem] text-[1.125rem] leading-[1.5] text-pretty">{e.sentence}</p>
        <p className="mt-4 text-[1rem] text-ink-2 wide:hidden">In it: {inside}.</p>
        <p className="mt-4 flex items-center gap-2.5 text-[1rem] max-wide:mt-1">
          <span>
            <span className="sr-only max-wide:hidden">In it: {inside}. </span>
            You need {e.needs}.
          </span>
          <ArrowRight className="size-5 flex-none transition-transform duration-300 ease-out group-hover/landing:translate-x-1.5" aria-hidden />
        </p>
      </div>
      <div aria-hidden>
        {gauges.map((g, i) => (
          <Gauge key={i} use={e.uses[i]} label={g.label} asked={asked} className={g.at} narrow={`${22 + (70 * (i + 0.5)) / gauges.length}%`} />
        ))}
      </div>
    </li>
  );
}

function Gauge({
  use,
  label,
  asked,
  className,
  narrow,
}: {
  use: Example["uses"][number];
  label: "left" | "right" | "above";
  asked: number;
  className: string;
  /** How far down it stands on a narrow page. */
  narrow: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const passed = usePassed(ref);
  const state = passed || asked ? "lit" : "still";
  return (
    <span
      ref={ref}
      data-way=""
      className={cn("water pointer-events-none absolute left-[16px] block size-0 max-wide:top-(--narrow) sm:max-wide:left-[30px]", className)}
      style={{ "--narrow": narrow } as CSSProperties}
    >
      {use.queue ? (
        <>
          <Pool r={30} state={state} className="max-wide:hidden" />
          <Pool r={12} state={state} className="wide:hidden" />
        </>
      ) : (
        <Ring state={state} color={use.color} hit={(passed ? 1 : 0) + asked * 2} className="absolute -top-[30px] -left-[30px]" />
      )}
      <span
        data-keep
        className={cn(
          "stands absolute top-[-0.75rem] text-[16px] whitespace-nowrap max-wide:hidden",
          label === "above" && "-top-[2.6rem] -translate-x-1/2",
          label === "right" && (use.queue ? "left-[42px]" : "left-[20px]"),
          label === "left" && (use.queue ? "right-[42px]" : "right-[20px]"),
        )}
      >
        {use.name}
      </span>
    </span>
  );
}
