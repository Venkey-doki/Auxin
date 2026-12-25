import { useEffect, useRef } from "react";
import { Outlet, ScrollRestoration, useLocation } from "react-router";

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

/** For a sheet with links in it: closing, it gives the focus back to its button, but not if a link has led to a new page. */
export const leaveFocusOnPage = (e: Event) => document.activeElement?.id === "main" && e.preventDefault();

/** What all pages share. Each page brings its own navigation and footer, because both stand in its water. */
export function Shell() {
  const { key, pathname, hash } = useLocation();
  const before = useRef(pathname);
  // The keyboard and a screen reader go where the link leads: to its #section, or to the start of a new page.
  useEffect(() => {
    const section = hash ? document.getElementById(hash.slice(1)) : null;
    if (section && section.tabIndex < 0) section.tabIndex = -1;
    if (section || before.current !== pathname) (section ?? document.getElementById("main"))?.focus({ preventScroll: true });
    before.current = pathname;
  }, [key, pathname, hash]);
  return (
    <>
      <a
        href="#main"
        onClick={(e) => {
          // The address stays as it is: only the keyboard moves on.
          e.preventDefault();
          document.getElementById("main")?.focus();
        }}
        className="stands sr-only rounded-[3px] bg-paper text-ink outline-offset-[-5px]! outline-ink! focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-5 focus:py-3"
      >
        Skip to the page
      </a>
      <Outlet />
      <ScrollRestoration storageKey={KEPT} getKey={placeOf} />
    </>
  );
}
