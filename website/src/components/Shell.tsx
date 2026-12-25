import { useEffect, useRef } from "react";
import { Outlet, ScrollRestoration, useLocation } from "react-router";
import { TooltipProvider } from "@/components/ui/tooltip";

const KEPT = "auxin.scroll";
/** A page that was not opened from within the site has no key of its own. */
const placeOf = (l: { key: string; pathname: string; hash: string }) => (l.key === "default" ? l.pathname + l.hash : l.key);
// "Back" and "reload" lead to where the reader was. A visit from elsewhere starts at the top, or at its #section.
if ((performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "navigate") {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEPT) ?? "{}") as Record<string, number>;
    delete kept[location.pathname + location.hash];
    sessionStorage.setItem(KEPT, JSON.stringify(kept));
  } catch {
    // Without storage nothing was kept.
  }
}

/** What all pages share. Each page brings its own navigation and footer, because both stand in its water. */
export function Shell() {
  const { pathname } = useLocation();
  const before = useRef(pathname);
  // A new page is read from its start, also with the keyboard and a screen reader.
  useEffect(() => {
    if (before.current === pathname) return;
    before.current = pathname;
    document.getElementById("main")?.focus({ preventScroll: true });
  }, [pathname]);
  return (
    <TooltipProvider delayDuration={150}>
      <a
        href="#main"
        onClick={(e) => {
          // The address stays as it is: only the keyboard moves on.
          e.preventDefault();
          document.getElementById("main")?.focus();
        }}
        className="stands sr-only rounded-[3px] bg-paper px-4 py-3 text-ink outline-offset-[-5px]! outline-ink! focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50"
      >
        Skip to the page
      </a>
      <Outlet />
      <ScrollRestoration storageKey={KEPT} getKey={placeOf} />
    </TooltipProvider>
  );
}
