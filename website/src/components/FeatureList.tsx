/** The list on the docs page "Everything Auxin does", and the field that filters it. The page's sections are drawn apart, so they share the words here. */
import { useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { useLocation } from "react-router";
import Counter from "@/components/bits/Counter";
import { Button } from "@/components/ui/button";
import { AREAS, NOT_YET, PROMISES, type Feature, type FeatureGroup } from "@/lib/features";

let words = "";
const readers = new Set<() => void>();
function setWords(next: string) {
  words = next;
  readers.forEach((read) => read());
}
const useWords = () =>
  useSyncExternalStore(
    (read) => {
      readers.add(read);
      return () => void readers.delete(read);
    },
    () => words,
  );

const parts = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);
/** Every word has to be in it, also if one is only in its group's title. */
const has = (f: Feature, title: string, query: string) => {
  const text = `${title} ${f.name} ${f.body} ${f.token ?? ""}`.toLowerCase();
  return parts(query).every((w) => text.includes(w));
};

/** The sections of the page. Links from the earlier website lead to the ids of the areas: run, flows, trace and map. */
export const PARTS: { id: string; title: string; lede?: string; groups: FeatureGroup[] }[] = [
  ...AREAS.map(({ slug, ...area }) => ({ id: slug, ...area })),
  { id: "everywhere", title: "Everywhere in the app", groups: [{ title: "", items: PROMISES }] },
  { id: "not-yet", title: "What it doesn't do yet", groups: [{ title: "", items: NOT_YET }] },
];
const countIn = (groups: FeatureGroup[], query: string) => groups.reduce((n, g) => n + g.items.filter((f) => has(f, g.title, query)).length, 0);
const count = (query: string) => PARTS.reduce((n, p) => n + countIn(p.groups, query), 0);
const TOTAL = count("");

/** The ids of the sections in which the filter leaves nothing. On every other page there is no filter, and none of them. */
export function useFilteredOut(): string[] {
  const query = useWords();
  return useMemo(() => (query ? PARTS.filter((p) => !countIn(p.groups, query)).map((p) => p.id) : []), [query]);
}

export function FeatureFilter() {
  const query = useWords();
  // Another visit to the page begins with the whole list.
  useEffect(() => () => setWords(""), []);
  // A link to a part that the filter hides, from the search for example, shows the whole list again, and then the part.
  const { hash, key } = useLocation();
  useEffect(() => {
    const part = document.getElementById(hash.slice(1));
    if (!words || !part || part.getClientRects().length) return;
    setWords("");
    const raf = requestAnimationFrame(() => {
      part.scrollIntoView();
      part.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [hash, key]);
  const found = count(query);
  return (
    <div role="search" aria-label="Filter the list">
      <div className="flex h-12 items-center gap-3 rounded-[4px] border-[1.5px] border-ink bg-paper-hi pr-1 pl-4 focus-within:outline-2 focus-within:outline-offset-3 focus-within:outline-ink">
        <Search className="size-[18px] flex-none text-ink-2" aria-hidden />
        <input
          value={query}
          onChange={(e) => setWords(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setWords("")}
          placeholder="Filter, such as redis or secrets"
          aria-label="Words to filter the list by"
          spellCheck={false}
          autoComplete="off"
          className="h-full min-w-0 flex-1 bg-transparent text-[1.0625rem] outline-none! placeholder:text-ink-2"
        />
        {query && (
          <Button
            variant="ghost"
            onClick={() => setWords("")}
            className="stands h-10 gap-1.5 rounded-[3px] px-2.5 text-[14px] text-ink-2 hover:bg-paper-2 hover:text-ink"
          >
            <X /> Clear
          </Button>
        )}
      </div>
      <p className="nums mt-2.5 text-[15px] text-ink-2" aria-hidden>
        <Counter value={found} fontSize="1em" fontWeight={640} textColor="var(--color-ink)" duration={0.4} bounce={0} motionBlur={false} /> of {TOTAL}
        {!found && `. Nothing here has “${query.trim()}” in it. Try one word, or a shorter one.`}
      </p>
      <p className="sr-only" role="status">
        {query && `${found} of ${TOTAL}`}
      </p>
    </div>
  );
}

/** One part of the list. Without a `lede` it is a plain list of its own. */
export function FeatureList({ lede, groups }: { lede?: string; groups: FeatureGroup[] }) {
  const query = useWords();
  const shown = groups.map((g) => ({ ...g, items: g.items.filter((f) => has(f, g.title, query)) })).filter((g) => g.items.length);
  if (!shown.length) return <span data-nothing />;
  return (
    <>
      {lede && !query && <p className="max-w-[66ch] text-pretty">{lede}</p>}
      {shown.map((g) => (
        <div key={g.title}>
          {g.title && <h3 className="pt-3 pb-1 text-[1.25rem] leading-snug font-[640] tracking-[-0.015em] [font-stretch:112%]">{g.title}</h3>}
          <dl>
            {g.items.map((f) => (
              <div key={f.name} className="grid gap-x-6 gap-y-1 border-b border-paper-line py-3.5 last:border-b-0 sm:grid-cols-[12rem_minmax(0,1fr)]">
                <dt className="stands">
                  <Marked text={f.name} query={query} />
                </dt>
                <dd className="text-[1rem] leading-[1.55] text-pretty">
                  <Marked text={f.body} query={query} />
                  {f.token && (
                    <code className="mt-1.5 block text-[13px] text-ink-2 [overflow-wrap:anywhere]">
                      <Marked text={f.token} query={query} />
                    </code>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </>
  );
}

function Marked({ text, query }: { text: string; query: string }): ReactNode {
  const all = parts(query).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!all.length) return text;
  return text.split(new RegExp(`(${all.join("|")})`, "gi")).map((part, i) =>
    i % 2 ? (
      <mark key={i} className="rounded-[2px] bg-ink text-paper">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}
