import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Waves } from "lucide-react";
import { Link, useParams } from "react-router";
import { isStop, RouteChart, RouteNews, RouteStrip, useReading, useRun } from "@/chart/ExampleRoute";
import { ChartPage } from "@/components/ChartPage";
import { A, List, Prose, Section } from "@/components/doc";
import { EXAMPLES, examplePath } from "@/content/examples";
import type { Example as Worked } from "@/content/examples/types";
import { cn } from "@/lib/utils";
import { NotFound } from "./NotFound";

export function Example() {
  const { slug } = useParams();
  const example = EXAMPLES.find((e) => e.slug === slug);
  return example ? <Page key={example.slug} example={example} /> : <NotFound />;
}

/** From here on there is room for the water beside the text: `wide:`. */
const WIDE = "(width >= 75rem)";
function useWide() {
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
  useEffect(() => {
    const media = matchMedia(WIDE);
    const look = () => setWide(media.matches);
    media.addEventListener("change", look);
    return () => media.removeEventListener("change", look);
  }, []);
  return wide;
}

function Page({ example: e }: { example: Worked }) {
  const wide = useWide();
  const stops = useMemo(() => e.way.filter(isStop), [e]);
  const ids = useMemo(() => e.steps.map((s) => s.id), [e]);
  const reading = useReading(ids);
  const run = useRun(stops);
  const at = EXAMPLES.indexOf(e);
  // Nothing that gets the focus, or that a link leads to, stops behind the strip at the top of the window. Set before the router scrolls.
  useLayoutEffect(() => {
    if (wide) return;
    const { style } = document.documentElement;
    style.scrollPaddingTop = "6rem";
    return () => void (style.scrollPaddingTop = "");
  }, [wide]);
  return (
    <ChartPage title={e.title} description={e.sentence}>
      <div className="relative max-wide:pt-32 wide:grid wide:grid-cols-[minmax(0,42.5rem)_minmax(0,1fr)] wide:gap-x-[8.25rem] wide:px-[5vw] wide:pt-[8.75rem]">
        {/* First, so that the keyboard comes to it before the text it stands beside. */}
        {wide && (
          <div data-keep className="relative -mt-[2.9rem] wide:col-start-2 wide:row-start-1">
            <div className="sticky top-[3.25rem] h-[calc(100svh-6.5rem)] max-h-[52rem] min-h-[34rem]">
              <RouteChart example={e} reading={reading} run={run} stops={stops} />
            </div>
          </div>
        )}
        <article data-land="left" data-land-narrow="full" className="land relative min-w-0 wide:col-start-1 wide:row-start-1">
          <header className="max-wide:px-5 max-wide:md:px-[5vw]">
            <h1 className="display text-[clamp(2.35rem,4.6vw,4rem)]">{e.title}</h1>
            <p className="mt-6 max-w-[38rem] text-[1.3rem] leading-[1.45] text-pretty max-sm:text-[1.1875rem]">{e.lede}</p>
          </header>
          {!wide && <RouteStrip example={e} reading={reading} run={run} stops={stops} />}
          <div className="max-w-[42.5rem] max-wide:px-5 max-wide:md:px-[5vw] max-wide:md:max-w-[calc(42.5rem+10vw)]">
            <section aria-labelledby="have" className="mt-10">
              <h2 id="have" className="stands text-[1.25rem]">
                What you have at the end
              </h2>
              <Prose className="mt-3">
                <List items={e.have} />
                <p>
                  You need {e.needs}, and <A to="/download">Auxin</A>. On Windows, run the commands in Git Bash.
                </p>
              </Prose>
            </section>
            <nav aria-labelledby="steps" className="mt-10">
              <h2 id="steps" className="stands text-[1.25rem]">
                The steps
              </h2>
              <ol className="nums mt-2 list-decimal pl-6 text-[1.0625rem] marker:text-ink-2">
                {e.steps.map((s) => (
                  <li key={s.id} className="py-1.5 pl-1">
                    <A to={`#${s.id}`}>{s.title}</A>
                  </li>
                ))}
              </ol>
            </nav>
            {e.steps.map((s) => (
              <Section key={s.id} id={s.id} title={s.title}>
                {s.body}
              </Section>
            ))}
          </div>
        </article>
      </div>
      <RouteNews run={run.run} stops={stops} />
      {/* The land runs on to the last water: the way back is lettered on it, and on a wide page the way on stands in the river. */}
      <nav
        aria-label="Other examples"
        className="land relative flex flex-col gap-x-16 gap-y-8 px-5 pt-20 pb-10 sm:flex-row sm:justify-between md:px-[5vw] wide:grid wide:grid-cols-[minmax(0,42.5rem)_minmax(0,1fr)] wide:gap-x-[8.25rem] wide:pt-24 wide:pb-20"
      >
        <Neighbour example={EXAMPLES[at - 1]} />
        <Neighbour example={EXAMPLES[at + 1]} on />
      </nav>
    </ChartPage>
  );
}

/** The next example up or down the river. `on` is the harder one. */
function Neighbour({ example: e, on = false }: { example?: Worked; on?: boolean }) {
  const Icon = !e ? Waves : on ? ArrowDown : ArrowUp;
  return (
    <Link
      to={e ? examplePath(e) : "/examples"}
      data-keep={on || undefined}
      className={cn("group block h-fit max-w-[27rem] rounded-[3px] py-1", on && "max-wide:sm:text-right wide:text-fg wide:outline-paper!")}
    >
      <span className="block text-[1.45rem] leading-[1.2] font-[640] tracking-[-0.025em] text-balance underline-offset-[6px] [font-stretch:116%] group-hover:underline">
        {e ? e.title : "All examples"}
      </span>
      <span className={cn("moves mt-2 flex items-center gap-2 text-[16px] text-ink-2", on && "max-wide:sm:justify-end wide:text-fg-2")}>
        <Icon className="size-4" aria-hidden /> {!e ? "the whole river" : on ? "downstream, a little harder" : "upstream, a little easier"}
      </span>
    </Link>
  );
}
