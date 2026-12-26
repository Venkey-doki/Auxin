/** Land and water: what every page draws once. */
import { contour, current, line, noise, rounded, sample, smooth, trace, type Calm, type Field, type Land, type Pt } from "./geo";

export interface Box {
  l: number;
  t: number;
  r: number;
  b: number;
}
export interface Stream {
  x: Float32Array;
  y: Float32Array;
  /** How visible the hairline is at each point, in six steps. */
  a: Uint8Array;
  n: number;
  phase: number;
  top: number;
  bottom: number;
}
export interface Chart {
  W: number;
  H: number;
  field: Field;
  land: string;
  bands: string[];
  /** The lines that echo the coast, nearest first, as points. */
  echoes: Pt[][][];
  streams: Stream[];
}
/** Where the current comes in: points along an edge, each with its value of the stream function, rising. */
export type Inflow = [x: number, y: number, level: number][];

export const SHADES = 5;
/** How visible the hairlines of a step are. */
export const shade = (step: number) => 0.036 * step;
const LEVELS = 88;

interface Surveyed {
  W: number;
  H: number;
  lands: Land[];
  field: Field;
  inflows: Inflow[];
  /** Lettering on the water, where the current thins out. */
  keep: Box[];
  /** A narrow page: everything lies closer to the shore. */
  tight: boolean;
  calm?: Calm;
}

export function drawChart({ W, H, lands, field, inflows, keep, tight, calm }: Surveyed): Chart {
  // Depth forgets the creases that distance has half way between two shores.
  let soft = Float32Array.from(field.dist);
  for (let n = 0; n < 7; n++) {
    const next = soft.slice();
    for (let id = field.nx + 1; id < soft.length - field.nx - 1; id++)
      if (field.dist[id] > 22) next[id] = (soft[id] * 2 + soft[id - 1] + soft[id + 1] + soft[id - field.nx] + soft[id + field.nx]) / 6;
    soft = next;
  }
  const deep = new Float32Array(soft.length);
  for (let id = 0; id < deep.length; id++) {
    const far = field.dist[id];
    if (far <= 0) {
      deep[id] = -20;
      continue;
    }
    const x = field.x0 + (id % field.nx) * field.h;
    const y = field.y0 + Math.floor(id / field.nx) * field.h;
    // The straight river is cut deep: all its bands lie between the two banks.
    const straight = calm?.(x, y) ?? 0;
    deep[id] = soft[id] * (1 + 0.75 * straight) + (1 - straight) * smooth(12, 70, far) * (22 * noise(x / 130 + 4, y / 130) + 9 * noise(x / 52, y / 52 + 7));
  }
  const bands = (tight ? [16, 34, 58, 92] : [30, 64, 104, 150]).map((d) => rounded(contour(field, (id) => deep[id], d)));
  const echoes = (tight ? [4, 9, 15.5, 24] : [5.5, 12.5, 21.5, 33, 48]).map((d) => contour(field, (id) => field.dist[id], d));

  const shoreGap = tight ? 28 : 54;
  const streams: Stream[] = [];
  for (const seeds of inflows)
    for (let i = 1; i < LEVELS; i++) {
      const level = i / LEVELS;
      const k = seeds.findIndex((s) => s[2] >= level);
      if (k < 1) continue;
      const f = (level - seeds[k - 1][2]) / (seeds[k][2] - seeds[k - 1][2]);
      const start: Pt = [seeds[k - 1][0] + (seeds[k][0] - seeds[k - 1][0]) * f, seeds[k - 1][1] + (seeds[k][1] - seeds[k - 1][1]) * f];
      const pts = trace(field, W, H, start, level);
      if (pts.length < 12) continue;
      let rank = 0;
      while (rank < 5 && i % (2 << rank) === 0) rank++;
      const s: Stream = {
        x: new Float32Array(pts.length),
        y: new Float32Array(pts.length),
        a: new Uint8Array(pts.length),
        n: pts.length,
        phase: (i * 0.618) % 1,
        top: Infinity,
        bottom: -Infinity,
      };
      pts.forEach(([x, y], p) => {
        s.x[p] = x;
        s.y[p] = y;
        s.top = Math.min(s.top, y);
        s.bottom = Math.max(s.bottom, y);
        const [vx, vy] = current(field, x, y);
        const gap = 1 / LEVELS / Math.max(1e-6, Math.hypot(vx, vy));
        const near = shoreGap * (1 - 0.6 * (calm?.(x, y) ?? 0));
        let a = smooth(4.5, 8, gap * (1 << rank)) * smooth(near - 6, near + 16, sample(field, field.dist, x, y) + 9 * noise(i * 3.7, p / 9));
        // The current thins out towards lettering, each line at its own distance, and only its faintest lines pass behind.
        const loose = 20 * noise(i * 1.3, 2.5);
        for (const k of keep) {
          if (y < k.t - 80 || y > k.b + 80) continue;
          const out = Math.hypot(Math.max(k.l - x, 0, x - k.r), Math.max(k.t - y, 0, y - k.b));
          if (out < 80) a = Math.min(a, 1 / SHADES + smooth(6 + loose * 0.5, (tight ? 28 : 46) + loose, out));
        }
        s.a[p] = Math.round(a * SHADES);
      });
      streams.push(s);
    }
  return { W, H, field, land: lands.map((l) => line(l.coast, true)).join(""), bands, echoes, streams };
}
