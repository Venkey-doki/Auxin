import { Link } from "react-router";
import { cn } from "@/lib/utils";

/** Auxin's mark: a paper ticket clipped to the steel rail, the app's signature object. */
function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="6 12 52 39" aria-hidden className={className}>
      <rect x="6" y="12" width="52" height="5" rx="1.5" fill="var(--color-fg-3)" />
      <rect x="15" y="17" width="34" height="34" fill="#efece4" />
      <rect x="21" y="24" width="5" height="20" rx="2.5" fill="#7aa2f7" />
      <rect x="30" y="26" width="13" height="5" rx="1" fill="#1c1d1f" />
      <rect x="30" y="35" width="8" height="4" rx="1" fill="#5c5b56" />
    </svg>
  );
}

/** The mark and the name, as a link to the start page. */
export function Logo({ large = false }: { large?: boolean }) {
  return (
    <Link to="/" className={cn("flex h-11 w-fit items-center", large ? "gap-3.5" : "gap-2.5")} aria-label="Auxin, start page">
      {/* Raised, so that the ticket and not the rail above it is level with the name. */}
      <Mark className={cn("-translate-y-[10%]", large ? "h-[42px]" : "h-[27px]")} />
      <span className={cn(large ? "text-[2.5rem]" : "text-[1.35rem]", "leading-none font-[680] tracking-[-0.03em] [font-stretch:120%]")}>Auxin</span>
    </Link>
  );
}

/** GitHub's mark, for links to the repository. */
export function GithubMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={className} fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}
