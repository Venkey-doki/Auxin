import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

/** The gauge: a drawn ring on the water that lights when the request passes. */
export function Ring({
  state,
  color,
  hit,
  className,
  style,
}: {
  state: "still" | "lit" | "waiting";
  color: string;
  /** Any new number sends a ring out from it. */
  hit?: number;
  className?: string;
  style?: CSSProperties;
}) {
  const c = state === "waiting" ? "var(--color-warm)" : color;
  return (
    <svg width="60" height="60" viewBox="-30 -30 60 60" className={cn("overflow-visible", className)} style={style} aria-hidden="true">
      {!!hit && <circle key={hit} r="9" fill="none" stroke={c} strokeWidth="1.5" className="gauge-hit" />}
      <circle
        r="8.5"
        fill="var(--color-rail)"
        stroke={state === "still" ? "var(--color-fg-2)" : c}
        strokeWidth={state === "still" ? 1.5 : 2.5}
        style={{ transition: "stroke .3s" }}
      />
      <circle r="3" fill={state === "still" ? "var(--color-fg-3)" : "var(--color-paper)"} />
    </svg>
  );
}
