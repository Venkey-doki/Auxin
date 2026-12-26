import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

/** The gauge: a drawn ring on the water that lights when the request passes. */
export function Ring({
  state,
  color = "var(--color-paper)",
  hit,
  failed = false,
  planned = false,
  className,
  style,
}: {
  state: "still" | "lit" | "waiting";
  /** Lit: paper, or the colour of a service or of a state that is real. */
  color?: string;
  /** Any new number sends a ring out from it. */
  hit?: number;
  /** A cross in it, because the colour alone doesn't tell everybody. */
  failed?: boolean;
  /** Dashed, as a chart draws what is only proposed. */
  planned?: boolean;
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
        strokeDasharray={planned ? "4 2.676" : undefined}
        style={{ transition: "stroke .3s" }}
      />
      {failed ? (
        <path d="M-3 -3L3 3M-3 3L3 -3" stroke="var(--color-paper)" strokeWidth="2" strokeLinecap="round" />
      ) : (
        <circle r="3" fill={state === "still" ? "var(--color-fg-3)" : "var(--color-paper)"} />
      )}
    </svg>
  );
}
