import type { ReactNode } from "react";
import type { Chart } from "./chart";
import { rounded } from "./geo";

/** The five steel tones, shallow to deep, and the lines that echo the coast. */
const BANDS = ["var(--color-surface-2)", "var(--color-surface)", "var(--color-bg)", "var(--color-rail)"];
const ECHO = [0.7, 0.5, 0.35, 0.23, 0.14];

/** What is drawn once: flat depth bands, the lines round the shore, and the land. */
export function Drawing({ chart, rim, children }: { chart: Chart; rim: string; children?: ReactNode }) {
  return (
    <svg width={chart.W} height={chart.H} className="absolute top-0 left-0" aria-hidden="true">
      <rect width={chart.W} height={chart.H} fill="var(--color-surface-3)" />
      {chart.bands.map((d, i) => (
        <path key={i} d={d} fill={BANDS[i]} fillRule="evenodd" stroke={rim} strokeWidth={1} />
      ))}
      {chart.echoes.map((loops, i) => (
        <path key={i} d={rounded(loops)} fill="none" stroke="var(--color-fg)" strokeOpacity={ECHO[i]} strokeWidth={1.1 - i * 0.08} />
      ))}
      <path d={chart.land} fill="var(--color-paper)" />
      {children}
    </svg>
  );
}
