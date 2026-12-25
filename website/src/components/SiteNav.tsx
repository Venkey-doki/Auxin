import { useState } from "react";
import { Menu, X } from "lucide-react";
import { Link, useLocation } from "react-router";
import { Button } from "@/components/ui/button";
import { NavigationMenu, NavigationMenuItem, NavigationMenuLink, NavigationMenuList } from "@/components/ui/navigation-menu";
import { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { NAV } from "@/content/site";
import { REPO_URL } from "@/lib/release";
import { cn } from "@/lib/utils";
import { GithubMark, Logo } from "./Logo";
import { leaveFocusOnPage } from "./Shell";

const item =
  "group inline-flex h-11 items-center gap-1.5 rounded-[3px] bg-transparent px-2.5 text-[15px] font-[560] [font-stretch:106%] hover:bg-transparent focus:bg-transparent lg:px-3.5";
const row = "group flex h-13 w-full items-center gap-2 text-[1.6rem] font-[620] tracking-[-0.02em] [font-stretch:114%]";
const name = "underline-offset-[7px] group-hover:underline group-aria-[current=page]:underline group-aria-[current=page]:decoration-2";

/** `ground` says what the links stand on: steel water, or on a wide docs page the paper land beside the river. */
export function SiteNav({ ground = "water" }: { ground?: "water" | "land" }) {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const here = (to: string) => (pathname === to || pathname.startsWith(`${to}/`) ? ("page" as const) : undefined);
  return (
    <header
      className={cn(
        "pointer-events-none absolute inset-x-0 top-0 z-30 flex h-[4.75rem] items-center justify-between px-5 md:px-[5vw]",
        ground === "land" && "wide:px-7",
      )}
    >
      <div data-keep className="water pointer-events-auto -ml-1 pl-1">
        <Logo />
      </div>
      <NavigationMenu
        viewport={false}
        className={cn("pointer-events-auto hidden flex-none md:flex", ground === "land" ? "over-shore" : "water")}
        aria-label="Site"
      >
        <NavigationMenuList data-keep className="-mr-2.5 lg:-mr-3.5">
          {NAV.map((n) => (
            <NavigationMenuItem key={n.to}>
              <NavigationMenuLink asChild>
                <Link to={n.to} aria-current={here(n.to)} className={item}>
                  <span className={name}>{n.label}</span>{" "}
                  {n.planned && <span className={cn("moves text-[13px] text-fg-2", ground === "land" && "wide:text-ink-2")}>planned</span>}
                </Link>
              </NavigationMenuLink>
            </NavigationMenuItem>
          ))}
          <NavigationMenuItem>
            <NavigationMenuLink asChild>
              <a href={REPO_URL} className={item}>
                <GithubMark className="size-[17px]" />
                <span className={name}>GitHub</span>
              </a>
            </NavigationMenuLink>
          </NavigationMenuItem>
        </NavigationMenuList>
      </NavigationMenu>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
          <Button data-keep variant="ghost" className="water pointer-events-auto -mr-2 h-11 gap-2 px-3 text-[15px] hover:bg-surface-3 md:hidden">
            <Menu className="size-5" /> Menu
          </Button>
        </SheetTrigger>
        <SheetContent
          side="top"
          showCloseButton={false}
          aria-describedby={undefined}
          onCloseAutoFocus={leaveFocusOnPage}
          className="land gap-0 border-0 bg-paper px-5 pt-4 pb-8 text-ink shadow-none"
        >
          <div className="flex items-center justify-between">
            <SheetTitle className="text-[1.35rem] font-[680] tracking-[-0.03em] [font-stretch:120%]">Auxin</SheetTitle>
            <SheetClose asChild>
              <Button variant="ghost" className="-mr-2 h-11 gap-2 px-3 text-[15px]">
                <X className="size-5" /> Close
              </Button>
            </SheetClose>
          </div>
          <ul className="mt-4 flex flex-col">
            {NAV.map((n) => (
              <li key={n.to}>
                <Link to={n.to} aria-current={here(n.to)} className={row} onClick={() => setOpen(false)}>
                  <span className={name}>{n.label}</span> {n.planned && <span className="moves text-[15px] tracking-normal text-ink-2">planned</span>}
                </Link>
              </li>
            ))}
            <li>
              <a href={REPO_URL} className={row}>
                <span className={name}>GitHub</span> <GithubMark className="size-5" />
              </a>
            </li>
          </ul>
        </SheetContent>
      </Sheet>
    </header>
  );
}
