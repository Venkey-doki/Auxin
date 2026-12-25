import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ListTree, Search, X } from "lucide-react";
import { Link, useParams } from "react-router";
import { useMeasured } from "@/chart/measure";
import { docsWorld } from "@/chart/page";
import { StillRiver } from "@/chart/StillRiver";
import { Tributaries } from "@/chart/Tributaries";
import { Prose, Section } from "@/components/doc";
import { DocsSearch } from "@/components/DocsSearch";
import { Footer } from "@/components/Footer";
import { SiteNav } from "@/components/SiteNav";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { docPath, PAGES } from "@/content/docs";
import type { DocPage } from "@/content/docs/types";
import { onMac } from "@/lib/platform";
import { usePage } from "@/lib/usePage";
import { cn } from "@/lib/utils";
import { NotFound } from "./NotFound";

/** On a wide page: where the shore stands, and how far the menu reaches into the water. */
const SHORE = 344;
const MENU_RIGHT = 262;

export function Docs() {
  const { slug } = useParams();
  const page = slug ? PAGES.find((p) => p.slug === slug) : PAGES[0];
  return page ? <DocsPage page={page} /> : <NotFound />;
}

function DocsPage({ page }: { page: DocPage }) {
  usePage(`${page.title} · Auxin docs`, page.lede);
  const root = useRef<HTMLDivElement>(null);
  const drawn = useMeasured(root, ({ page: { W, H } }) => docsWorld(W, H, W >= 1200 ? SHORE : 0, MENU_RIGHT));
  const [searching, setSearching] = useState(false);
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      setSearching((s) => !s);
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  const at = PAGES.indexOf(page);

  return (
    <div ref={root} data-water="" className={cn("relative isolate min-h-svh", !drawn && "bg-paper")}>
      {drawn && <StillRiver chart={drawn.world} />}
      <SiteNav ground="land" />
      <div className="relative z-10 wide:grid wide:min-h-svh wide:grid-cols-[21.5rem_minmax(0,1fr)]">
        <aside className="water hidden wide:block">
          <div className="sticky top-0 flex h-svh w-[17.5rem] flex-col pt-[5.25rem] pl-1">
            {/* The river comes in at the top of the window and runs on into the menu. */}
            <span className="absolute top-0 left-[13.25px] h-[8.75rem] w-[1.5px] bg-fg-3 opacity-75" aria-hidden />
            <span className="absolute top-0 left-[12.75px] h-[8.75rem] w-[2.5px] bg-paper" aria-hidden />
            <Button
              variant="ghost"
              onClick={() => setSearching(true)}
              className="mb-3 ml-[31px] h-11 w-[13.5rem] flex-none justify-start gap-2.5 rounded-[4px] border-line-strong bg-surface px-3 text-[15px] font-normal text-fg-2 hover:bg-surface-3 hover:text-fg"
            >
              <Search /> Search the docs
              <Kbd className="ml-auto bg-surface-3 text-fg-2">{onMac ? "⌘K" : "Ctrl K"}</Kbd>
            </Button>
            <ScrollArea className="min-h-0 flex-1">
              <div className="pr-3">
                <Tributaries current={page.slug} width={256} />
              </div>
            </ScrollArea>
          </div>
        </aside>

        <div className="land flex justify-between gap-12 px-5 pt-28 pb-10 md:px-[5vw] wide:pt-[8.75rem] wide:pr-[4vw] wide:pl-14">
          <main id="main" tabIndex={-1} className="flex w-full max-w-[42.5rem] min-w-0 flex-col">
            <div className="mb-8 flex gap-2 wide:hidden">
              <Sheet open={menu} onOpenChange={setMenu}>
                <SheetTrigger asChild>
                  <Button
                    variant="outline"
                    className="stands h-11 gap-2 rounded-[4px] border-[1.5px] border-ink bg-transparent px-3.5 text-[15px] hover:bg-ink hover:text-paper"
                  >
                    <ListTree /> All docs pages
                  </Button>
                </SheetTrigger>
                <SheetContent side="left" showCloseButton={false} aria-describedby={undefined} className="water w-[19rem]! gap-0 border-0 bg-bg shadow-none">
                  <div className="flex items-center justify-between py-3 pr-2 pl-5">
                    <SheetTitle className="stands text-[17px]">Docs</SheetTitle>
                    <SheetClose asChild>
                      <Button variant="ghost" className="h-11 gap-2 px-3 text-[15px] hover:bg-surface-3">
                        <X className="size-5" /> Close
                      </Button>
                    </SheetClose>
                  </div>
                  <ScrollArea className="min-h-0 flex-1">
                    <div className="px-5 pb-8">
                      <Tributaries current={page.slug} width={256} onOpen={() => setMenu(false)} />
                    </div>
                  </ScrollArea>
                </SheetContent>
              </Sheet>
              <Button
                variant="outline"
                onClick={() => setSearching(true)}
                className="stands h-11 gap-2 rounded-[4px] border-[1.5px] border-ink bg-transparent px-3.5 text-[15px] hover:bg-ink hover:text-paper"
              >
                <Search /> Search
              </Button>
            </div>

            <article>
              <h1 id="top" className="display scroll-mt-40 text-[clamp(2.5rem,5vw,4.25rem)]">
                {page.title}
              </h1>
              <p className="mt-6 text-[1.3rem] leading-[1.45] text-balance">{page.lede}</p>
              {page.intro && <Prose className="mt-6">{page.intro}</Prose>}
              {page.sections.map((s) => (
                <Section key={s.id} id={s.id} title={s.title}>
                  {s.body}
                </Section>
              ))}
            </article>

            <nav aria-label="Previous and next page" className="mt-16 grid grid-cols-2 gap-3 border-t-[1.5px] border-ink pt-3">
              {[PAGES[at - 1], PAGES[at + 1]].map((p, i) =>
                p ? (
                  <Link key={p.slug} to={docPath(p)} className={cn("group flex flex-col items-start rounded-[4px] py-3", i && "items-end text-right")}>
                    <span className="block text-[14px] text-ink-2">{i ? "Next" : "Previous"}</span>
                    <span
                      className={cn(
                        "mt-0.5 inline-flex items-center gap-2 text-[1.2rem] leading-snug font-[640] tracking-[-0.02em] underline-offset-[6px] [font-stretch:114%] group-hover:underline",
                        i && "flex-row-reverse",
                      )}
                    >
                      {i ? <ArrowRight className="size-5 flex-none" aria-hidden /> : <ArrowLeft className="size-5 flex-none" aria-hidden />} {p.name}
                    </span>
                  </Link>
                ) : (
                  <span key={i} />
                ),
              )}
            </nav>
            <Footer quiet />
          </main>
          {page.sections.length > 0 && <OnThisPage key={page.slug} page={page} />}
        </div>
      </div>
      <DocsSearch open={searching} onOpenChange={setSearching} />
    </div>
  );
}

function OnThisPage({ page }: { page: DocPage }) {
  const [current, setCurrent] = useState("top");
  const sections = [{ id: "top", title: page.title }, ...page.sections];
  useEffect(() => {
    const ids = ["top", ...page.sections.map((s) => s.id)];
    let raf = 0;
    const read = () => {
      raf = 0;
      const end = scrollY > 0 && scrollY + innerHeight >= document.documentElement.scrollHeight - 4;
      setCurrent(
        end
          ? ids[ids.length - 1]
          : (ids.findLast((id) => (document.getElementById(id)?.getBoundingClientRect().top ?? Infinity) < innerHeight * 0.34) ?? "top"),
      );
    };
    const ask = () => (raf ||= requestAnimationFrame(read));
    ask();
    addEventListener("scroll", ask, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      removeEventListener("scroll", ask);
    };
  }, [page]);
  return (
    <nav aria-label="On this page" className="hidden w-[13.5rem] flex-none min-[1320px]:block">
      <div className="sticky top-28">
        <p className="stands text-[14px]">On this page</p>
        <ul className="relative mt-3 before:absolute before:top-5 before:bottom-5 before:left-[7px] before:w-px before:bg-ink before:content-['']">
          {sections.map((s) => {
            const on = s.id === current;
            return (
              <li key={s.id}>
                <Link
                  to={`#${s.id}`}
                  aria-current={on ? "location" : undefined}
                  className={cn(
                    "relative flex min-h-10 items-center gap-3 py-1.5 text-[15px] leading-snug underline-offset-4 hover:underline",
                    on ? "font-[600]" : "text-ink-2",
                  )}
                >
                  <span
                    className={cn(
                      "size-[15px] flex-none rounded-full border-[1.5px] border-ink bg-paper transition-[border-width] duration-200",
                      on && "border-[4.5px]",
                    )}
                    aria-hidden
                  />
                  {s.title}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );
}
