import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { Link } from "react-router";
import { NAV, NOTE } from "@/content/site";
import { REPO_URL } from "@/lib/release";
import { cn } from "@/lib/utils";
import { Logo } from "./Logo";
import { Way } from "./Way";

const link = "link inline-flex h-11 items-center gap-1.5 px-3";

function Links({ soon }: { soon: string }) {
  return (
    <>
      {NAV.map((n) => (
        <li key={n.to}>
          <Link to={n.to} className={link}>
            {n.label} {n.soon && <span className={cn("moves text-[14px]", soon)}>soon</span>}
          </Link>
        </li>
      ))}
      <li>
        <a href={REPO_URL} className={link}>
          Source on GitHub <ExternalLink className="size-3.5" aria-hidden />
        </a>
      </li>
    </>
  );
}

/**
 * The end of every page, on the last water. `end` is the lettering of the gauge where the page's line comes to its end:
 * only a page with a line has one. `quiet` is the docs' form, set on their land.
 */
export function Footer({ end, quiet = false }: { end?: ReactNode; quiet?: boolean }) {
  if (quiet)
    return (
      <footer className="mt-20 border-t border-paper-line pt-6">
        <ul className="-ml-3 flex flex-wrap text-[15px]">
          <Links soon="text-ink-2" />
        </ul>
        <p className="mt-2 text-[14px] text-ink-2">{NOTE}</p>
      </footer>
    );
  return (
    <footer className="water relative z-10 pt-14 pr-5 pb-10 pl-[2.9rem] sm:pl-20 wide:px-[5vw] wide:pb-12">
      <div data-foot="" className={cn("relative wide:pt-6", end ? "max-wide:pt-24" : "max-wide:pt-6")}>
        <div data-keep className="-ml-2.5 w-fit">
          <Logo large />
        </div>
        <ul data-keep className="mt-7 -ml-3 flex max-w-[44rem] flex-wrap text-[16px]">
          <Links soon="text-fg-2" />
        </ul>
        <p data-keep className="mt-4 w-fit max-w-[24rem] text-[15px] text-fg-2 sm:max-w-none">
          {NOTE}
        </p>
        {end && (
          <Way className="top-[34px] left-[-24px] sm:left-[-45px] wide:top-[92px] wide:right-[10px] wide:left-auto">
            <span data-keep className="absolute top-[-0.8rem] left-6 text-left whitespace-nowrap wide:right-6 wide:left-auto wide:text-right">
              {end}
            </span>
          </Way>
        )}
      </div>
    </footer>
  );
}
