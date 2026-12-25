import { useRef, type ReactNode } from "react";
import { usePassed } from "@/chart/water";
import { cn } from "@/lib/utils";
import { Ring } from "./Ring";

/**
 * "The request passes here": a gauge on the page's line. Place it with classes (it is `absolute` and has no size of its own, so its
 * place is the middle of the ring), on water. The line goes through all of them in the order of the page.
 *
 * `children` is its lettering: place it from the gauge, for example `absolute top-[-10px] left-[18px] whitespace-nowrap`, and give it
 * `data-keep` so that the current keeps off it. While the request has passed, the element has `data-passed`: style what follows it
 * with `group-data-passed/way:...`.
 */
export function Way({
  color = "var(--color-ok)",
  bend = false,
  className,
  children,
}: {
  /** The colour of the ring once the request has passed. */
  color?: string;
  /** Only a bend in the line: no ring. */
  bend?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const passed = usePassed(ref);
  return (
    <span ref={ref} data-way="" data-passed={passed || undefined} className={cn("group/way water pointer-events-none absolute block size-0", className)}>
      {!bend && <Ring state={passed ? "lit" : "still"} color={color} hit={passed ? 1 : 0} className="absolute -top-[30px] -left-[30px]" />}
      {children}
    </span>
  );
}
