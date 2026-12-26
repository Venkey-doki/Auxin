/** The line one request leaves on a page: through its gauges in order, and by water. */
import { route, sample, spline, waterWay, type Field, type Pt, type Route } from "./geo";
import type { Box } from "./chart";

const inside = (b: Box, x: number, y: number, by = 4) => x > b.l - by && x < b.r + by && y > b.t - by && y < b.b + by;

/** Points between the stops, so that a line through all of them goes round land and lettering. `stops` are always met exactly. */
export function byWater(field: Field, stops: Pt[], lettering: Box[], narrow: boolean): Pt[] {
  const out: Pt[] = [stops[0]];
  const every = narrow ? 70 : 120;
  for (let i = 1; i < stops.length; i++) {
    const [a, b] = [stops[i - 1], stops[i]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // Its own lettering stands beside a gauge: near the ends of a leg nothing is in the way.
    const clear = Array.from({ length: Math.floor(long / 10) }, (_, k) => (k + 1) * 10).every((d) => {
      const [x, y] = [a[0] + ((b[0] - a[0]) * d) / long, a[1] + ((b[1] - a[1]) * d) / long];
      return Math.min(d, long - d) < 24 || (sample(field, field.dist, x, y) > (narrow ? 3 : 6) && !lettering.some((k) => inside(k, x, y)));
    });
    if (!clear) {
      const way = waterWay(field, a, b, (x, y) => (lettering.some((k) => inside(k, x, y, 8)) ? 6 : 0), narrow ? 16 : 62);
      let from = a;
      for (const p of way ?? [])
        if (Math.hypot(p[0] - from[0], p[1] - from[1]) >= every && Math.hypot(p[0] - b[0], p[1] - b[1]) >= every * 0.4) out.push((from = p));
    }
    out.push(b);
  }
  return out;
}

/** The whole line, and which stretches of it cross land: [from, to] in px along it. */
export function layLine(field: Field, points: Pt[]): Route & { dry: [number, number][] } {
  const r = route(spline(points, false));
  const dry: [number, number][] = [];
  r.pts.forEach((p, i) => {
    if (sample(field, field.dist, ...p) >= 0) return;
    const last = dry[dry.length - 1];
    if (last && r.len[i] - last[1] < 12) last[1] = r.len[i];
    else dry.push([r.len[i], r.len[i]]);
  });
  return { ...r, dry };
}
