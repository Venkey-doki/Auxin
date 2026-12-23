import { NavLink, Outlet, ScrollRestoration } from "react-router";
import { REPO_URL } from "../lib/release";
import { GithubMark, Mark, Wordmark } from "./Logo";
import { cx, steelClass } from "./ui";

const navLink = ({ isActive }: { isActive: boolean }) => steelClass("ghost", cx(isActive && "bg-surface-3 text-fg"));

export function Layout() {
  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-paper focus:px-3 focus:py-1.5 focus:text-ink"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-40 flex h-14 items-center justify-between border-b border-line bg-rail/95 px-[clamp(16px,3vw,32px)] backdrop-blur-sm">
        <NavLink to="/" className="group flex items-center gap-2.5 text-fg-2 hover:text-fg" aria-label="Auxin home">
          <Mark size={26} />
          <Wordmark className="max-[380px]:hidden" />
        </NavLink>
        <nav aria-label="Site" className="flex items-center gap-0.5">
          <NavLink to="/features" className={navLink}>
            Features
          </NavLink>
          <NavLink to="/download" className={navLink}>
            Download
          </NavLink>
          <NavLink to="/guide" className={navLink}>
            Guide
          </NavLink>
          <a href={REPO_URL} className={steelClass("ghost")}>
            <GithubMark className="size-[14px]" />
            <span className="max-sm:sr-only">GitHub</span>
          </a>
        </nav>
      </header>
      <main id="main">
        <Outlet />
      </main>
      <footer className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-line bg-rail px-[clamp(16px,3vw,32px)] pt-7 pb-10 text-[13px] text-fg-3">
        <span className="flex items-center gap-2.5 text-fg-2">
          <Mark size={20} />
          <Wordmark className="text-[12px]" />
        </span>
        <span className="flex-[1_1_280px]">A local microservice manager. Everything it stores stays on your machine.</span>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-4 gap-y-1 [&_a]:text-fg-2 [&_a:hover]:text-fg [&_a:hover]:underline">
          <NavLink to="/features">Features</NavLink>
          <NavLink to="/download">Download</NavLink>
          <NavLink to="/guide">Guide</NavLink>
          <a href={REPO_URL}>GitHub</a>
          <a href={`${REPO_URL}/issues`}>Issues</a>
        </nav>
      </footer>
      <ScrollRestoration />
    </>
  );
}
