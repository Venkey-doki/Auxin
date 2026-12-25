import { useMemo } from "react";
import { noise, rounded, type Pt } from "@/chart/geo";
import { cn } from "@/lib/utils";

/** A queue is a pool: still rings, amber only while a message waits in it. */
export function Pool({ r, state, className }: { r: number; state: "still" | "lit" | "waiting"; className?: string }) {
  const rings = useMemo(
    () =>
      [1, 0.7, 0.4].map((k) =>
        rounded([
          Array.from({ length: 9 }, (_, i): Pt => {
            const a = (i / 9) * Math.PI * 2;
            const q = r * k * (1.06 + 0.09 * noise(i * 1.9, 3));
            return [Math.cos(a) * q, Math.sin(a) * q * 0.76];
          }),
        ]),
      ),
    [r],
  );
  const ink = { still: "var(--color-fg-2)", lit: "var(--color-paper)", waiting: "var(--color-warm)" }[state];
  return (
    <svg width="1" height="1" className={cn("absolute overflow-visible", className)} aria-hidden="true">
      {rings.map((d, i) => (
        <path
          key={i}
          d={d}
          fill={i ? "none" : "var(--color-rail)"}
          stroke={ink}
          strokeOpacity={[1, 0.65, 0.4][i]}
          strokeWidth={state === "still" ? 1.25 : 1.75 - i * 0.25}
          style={{ transition: "stroke .35s" }}
        />
      ))}
      {state === "waiting" && <circle r={Math.max(3, r * 0.13)} cx={r * 0.34} fill="var(--color-warm)" className="eddy" />}
    </svg>
  );
}
