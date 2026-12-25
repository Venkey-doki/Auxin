import { useEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import BranchedMenu from "@/components/bits/BranchedMenu";
import { docPath, DOCS } from "@/content/docs";
import { noise } from "./geo";

/** The heights of React Bits' BranchedMenu as it is set here: a group's name, its rows, and the space between groups. */
const HEAD = 40;
const ROW = 40;
const PAD = 6;
const GAP = 6;
/** Where the river runs, and where a branch ends. */
const X = 10;
const END = 47;

/** The river is never quite straight, but it leaves the top of the menu where the water above it ends. */
const bed = (y: number) => X + Math.min(1, Math.max(0, y) / 60) * 2.6 * noise(y / 58, 3.5);
const river = (to: number, from = 0) => {
  let d = `M${bed(from).toFixed(1)} ${from}`;
  const steps = Math.ceil((to - from) / 12);
  for (let i = 1; i <= steps; i++) {
    const y = from + ((to - from) * i) / steps;
    d += `L${bed(y).toFixed(1)} ${y.toFixed(1)}`;
  }
  return d;
};
/** A branch parts from the river a little upstream and swings over to its page. */
const branch = (y: number) => {
  const from = y - 27;
  return `C${bed(from + 14).toFixed(1)} ${(from + 17).toFixed(1)} ${X + 7} ${y} ${X + 24} ${y}L${END} ${y}`;
};

const ITEMS = DOCS.map((g) => ({ label: g.name, children: g.pages.map((p) => ({ value: p.slug, label: p.name, to: docPath(p) })) }));
const groupOf = (slug: string) => DOCS.findIndex((g) => g.pages.some((p) => p.slug === slug));

/** The docs' menu: one river down its left side, a tributary for each page, and the way traced to the page you are on. */
export function Tributaries({ current, width, onOpen }: { current: string; width: number; onOpen?: () => void }) {
  const [open, setOpen] = useState(() => DOCS.map((_, i) => i));
  const reduce = useReducedMotion() ?? false;
  const root = useRef<HTMLDivElement>(null);

  // The group of the page you go to is open, however you got there.
  const [shown, setShown] = useState(current);
  if (shown !== current) {
    setShown(current);
    if (!open.includes(groupOf(current))) setOpen([...open, groupOf(current)]);
  }

  const { pages, height } = useMemo(() => {
    let y = 0;
    const pages: { slug: string; y: number }[] = [];
    DOCS.forEach((g, i) => {
      y += HEAD;
      if (open.includes(i)) {
        g.pages.forEach((p, k) => pages.push({ slug: p.slug, y: y + PAD + k * ROW + ROW / 2 }));
        y += PAD * 2 + g.pages.length * ROW;
      }
      if (i < DOCS.length - 1) y += GAP;
    });
    return { pages, height: y };
  }, [open]);
  const here = pages.find((p) => p.slug === current);
  const way = here && river(here.y - 27) + branch(here.y);

  // In a low window the menu scrolls by itself: keep the page you are on in sight.
  const y = here?.y;
  useEffect(() => {
    const view = root.current?.closest('[data-slot="scroll-area-viewport"]');
    if (y === undefined || !view) return;
    if (y < view.scrollTop + 40 || y > view.scrollTop + view.clientHeight - 60) view.scrollTop = y - view.clientHeight / 2;
  }, [y]);

  return (
    <div ref={root} className="tributaries relative min-h-[calc(100svh-9rem)]" style={{ width }}>
      {/* The river runs on past the last page, to the bottom of the window. */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <svg className="absolute top-0 left-0 overflow-visible" width={END} height={height} fill="none" strokeLinecap="round">
          <path d={river(2400)} stroke="var(--color-fg-3)" strokeWidth="1.5" strokeOpacity="0.75" />
          {pages.map((p) => (
            <path key={p.slug} d={`M${bed(p.y - 27).toFixed(1)} ${p.y - 27}${branch(p.y)}`} stroke="var(--color-fg-3)" strokeWidth="1.5" strokeOpacity="0.75" />
          ))}
          {way && <Traced key={current} way={way} still={reduce} />}
          {here && (
            <g transform={`translate(${END} ${here.y})`}>
              <circle r="7.5" fill="var(--color-rail)" stroke="var(--color-paper)" strokeWidth="2.25" />
            </g>
          )}
        </svg>
        {way && (
          <span
            key={current}
            className="arrive pointer-events-none absolute top-0 left-0 z-10 size-2 rounded-full bg-ok ring-2 ring-rail"
            style={{ offsetPath: `path("${way}")` }}
          />
        )}
      </div>
      <BranchedMenu
        items={ITEMS}
        openItems={open}
        active={current}
        onToggle={(i, now) => setOpen((all) => (now ? [...all, i] : all.filter((k) => k !== i)))}
        onSelect={onOpen}
        width={width}
        rowHeight={ROW}
        indent={END + 8}
        foldDuration={0}
        fontSize={15}
        color="#e9e7e1"
        accentColor="#efece4"
        className="gap-1.5 pl-0! tracking-normal! before:hidden!"
      />
    </div>
  );
}

let first = true;
/** The bright line to the page you are on. On the first page of a visit it is simply there; to every page after that it runs. */
function Traced({ way, still }: { way: string; still: boolean }) {
  const [there] = useState(still || first);
  useEffect(() => {
    first = false;
  }, []);
  return (
    <motion.path
      d={way}
      stroke="var(--color-paper)"
      strokeWidth="2.5"
      initial={there ? false : { pathLength: 0 }}
      animate={{ pathLength: 1 }}
      transition={{ duration: 0.6, ease: [0.23, 1, 0.32, 1] }}
    />
  );
}
