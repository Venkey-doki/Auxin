/** The landing page: the first screen's own river, and below it one line that joins every section. */
import { drawChart, type Box, type Chart } from "./chart";
import { buildBanks, isWide } from "./banks";
import { buildField, nearest, noise, route, sample, spline, survey, type Calm, type Field, type Land, type Pt, type Route } from "./geo";
import type { PageBoxes } from "./measure";
import { byWater, layLine } from "./way";
import type { Anchor } from "./progress";
import { HOPS } from "../content/request";

/** From this width on the first screen's island lies beside the headland, not below it (`beside` in index.css). */
const BESIDE = 896;

type Place = "right" | "left" | "above" | "aboveLeft" | "below" | "belowRight" | "belowLeft";
export interface Gauge {
  id: string;
  x: number;
  y: number;
  /** Where its lettering stands: a point, and which edge of the text is set on it. */
  text: { x: number; y: number; align: "start" | "center" | "end" };
}
interface Hint {
  x: number;
  y: number;
  align: "start" | "end";
}
export interface World extends Chart {
  /** The first screen's part of the request. */
  hero: {
    bottom: number;
    gauges: Gauge[];
    pool: { x: number; y: number; r: number };
    island: { x: number; y: number };
    hint: Hint;
    /** Lettering that a request keeps off on its way in. */
    quiet: Box[];
    trunk: Route;
    left: Route;
    right: Route;
    after: Route;
  };
  /** The one line that joins the page. */
  main: ReturnType<typeof layLine>;
  /** Scroll anchors for that line, from the first screen down. */
  anchors: Anchor[];
  /** How far along the line each gauge of a section stands, in the order of the page. */
  stops: number[];
  /** The river pulled straight, where the request is timed. */
  strait?: {
    /** It stands upright on a narrow page. */
    upright: boolean;
    box: Box;
    /** Where it runs on the page: its height, or on a narrow page how far from the left. */
    axis: number;
    /** Where the request enters it and where it leaves it, along the line. */
    from: number;
    to: number;
  };
  /** The point of the line beside the app. */
  mooring?: Pt;
  /** From each spring down to the river. */
  brooks: Route[];
  locks: Lock[];
}
/** A gate across the river: where the line passes it, the two shores there, and how far along the line it stands. */
export interface Lock {
  x: number;
  y: number;
  l: number;
  r: number;
  s: number;
}

/** What the page measures before the land is drawn. */
interface LandingBoxes extends PageBoxes {
  foot: number;
  /** Where the first screen ends. */
  fold: number;
  hero: Box;
  /** The height at which something lies moored to the line. */
  moor: number;
  springs: Pt[];
  /** The middle of each lock gate. */
  locks: Pt[];
}

/* ---------- the first screen ---------- */

/** Half way round the island, from the top point to the bottom one, as wide as `side`. */
const oval = (a: Pt, b: Pt, side: number): Pt[] =>
  Array.from({ length: 13 }, (_, i): Pt => {
    const t = (i / 12) * Math.PI;
    const mid = a[0] + ((b[0] - a[0]) * i) / 12;
    return [mid + (side - mid) * Math.sin(t) ** 0.8, (a[1] + b[1]) / 2 - ((b[1] - a[1]) / 2) * Math.cos(t)];
  });

type Spot = [id: string, x: number, y: number];
const spot = (list: Spot[], id: string): Pt => list.find((g) => g[0] === id)!.slice(1) as Pt;

/** The two ways round the island, a little irregular, with the gauges set exactly on them. */
function ways(list: Spot[], west: number, east: number) {
  const [from, to] = [spot(list, "gateway"), spot(list, "queue")];
  const bend = (side: number) =>
    route(
      spline(oval(from, to, side), false).map(([x, y], i, all): Pt => {
        const k = Math.sin((i / (all.length - 1)) * Math.PI) * Math.min(6, Math.abs(west - east) / 60);
        return [x + k * noise(y / 120, side), y];
      }),
    );
  const left = bend(west);
  const right = bend(east);
  for (const g of list) {
    const r = g[0] === "auth" ? left : g[0] === "orders" || g[0] === "redis" ? right : undefined;
    if (r) g[1] = r.pts.reduce((a, b) => (Math.abs(b[1] - g[2]) < Math.abs(a[1] - g[2]) ? b : a))[0];
  }
  return { left, right };
}

const LINE = 36;
const hits = (a: Box, b: Box, by = 0) => a.l < b.r + by && a.r > b.l - by && a.t < b.b + by && a.b > b.t - by;

/** Set each gauge's lettering where it stands free: off the request's way, off the shores and off the other names. */
function letter(list: Spot[], routes: Pt[][], lands: Land[], taken: Box[], pool: { r: number }, W: number, small: boolean) {
  const shore = lands.flatMap((l) => l.coast.filter((_, i) => i % 3 === 0));
  const placed = [...taken, ...list.map(([, x, y]): Box => ({ l: x - 10, t: y - 10, r: x + 10, b: y + 10 }))];
  const boxes: Box[] = [];
  const gauges = list.map(([id, x, y], n): Gauge => {
    const service = HOPS.find((h) => h.id === id)!.service;
    const w = id === "queue" ? 104 : service.length * (small ? 7.25 : 8.2);
    const [rx, ry] = id === "queue" ? [pool.r + 12, pool.r * 0.8 + 8] : [small ? 15 : 18, 15];
    const at: Record<Place, Box> = {
      right: { l: x + rx, t: y - 10, r: x + rx + w, b: y - 10 + LINE },
      left: { l: x - rx - w, t: y - 10, r: x - rx, b: y - 10 + LINE },
      above: { l: x + 14, t: y - ry + 10 - LINE, r: x + 14 + w, b: y - ry + 10 },
      aboveLeft: { l: x - 13 - w, t: y + 2 - LINE, r: x - 13, b: y + 2 },
      below: { l: x - w / 2, t: y + ry, r: x + w / 2, b: y + ry + LINE },
      belowRight: { l: x + 12, t: y + ry - 2, r: x + 12 + w, b: y + ry - 2 + LINE },
      belowLeft: { l: x - 12 - w, t: y + ry - 2, r: x - 12, b: y + ry - 2 + LINE },
    };
    let best = "right" as Place;
    let least = Infinity;
    const order: Place[] = id === "gateway" ? ["above", "right"] : ["right", "below", "belowRight", "aboveLeft", "above", "left", "belowLeft"];
    order.forEach((place, i) => {
      const b = at[place];
      const over = (pts: Pt[], by: number) => pts.reduce((c, p) => c + (p[0] > b.l - by && p[0] < b.r + by && p[1] > b.t - by && p[1] < b.b + by ? 1 : 0), 0);
      let bad = i * 0.5 + 3 * routes.reduce((c, r) => c + over(r, small ? 4 : 7), 0) + 2 * over(shore, small ? 8 : 26);
      if (b.l < 6 || b.r > W - 5) bad += 200;
      // A name with a line or a shore through it cannot be read.
      if ([...routes, shore].some((r) => over(r, 1))) bad += 200;
      placed.forEach((o, k) => k !== taken.length + n && hits(o, b, 4) && (bad += 200));
      if (bad < least) [least, best] = [bad, place];
    });
    const b = at[best];
    placed.push(b);
    boxes.push(b);
    const align = ["left", "aboveLeft", "belowLeft"].includes(best) ? "end" : best === "below" ? "center" : "start";
    return { id, x, y, text: { x: align === "end" ? b.r : align === "start" ? b.l : x, y: b.t, align } };
  });
  return { gauges, boxes };
}

/** What the two layouts of the first screen have to say. */
interface Opening {
  headland: Pt[];
  island: Pt[];
  islandAt: Pt;
  islandScale: number;
  list: Spot[];
  pool: { x: number; y: number; r: number };
  hint: Hint;
  hintBox: Box;
  west: number;
  east: number;
  /** The request's way in, and its way from the queue to the model. */
  trunk: Pt[];
  after: Pt[];
  /** The first points of the page's line. */
  out: Pt[];
  /** The current along the top and the upper sides: [level at the top left corner, at the top right one, height of the right side's 1]. */
  inflow: [number, number, number];
  first: { pad: number; slope: number };
}

function wideOpening({ W, fold, hero: h }: LandingBoxes): Opening {
  const snug = W < 1360;
  const compact = !isWide();
  const tip = h.r + W * (snug ? 0.054 : 0.062);
  const u = (f: number) => tip + f * (W - tip);
  const v = (f: number) => h.t + f * (h.b - h.t);
  // A lower window draws the same river closer together.
  const q = Math.min(1.1, Math.max(0.77, fold / 900));
  const k = compact ? 0.7 + (W - BESIDE) / 2400 : (snug ? 0.94 : 1) * Math.min(1, 0.3 + 0.7 * q);
  // The longest name in the right channel has to fit. With less room the island stands as far right as it lets it.
  const names = W - (compact ? 126 : 141);
  const ix = compact ? names - 124 * k - 0.35 * (names - tip - 16 - 246 * k) : u(snug ? 0.47 : 0.5);
  const iy = fold * 0.475;
  const queue: Pt = [ix - 14, iy + 282 * q];
  const gate: Pt = [ix - 8, iy - 252 * q];
  // Downstream of the queue, also in a high window, where the queue lies below the headland.
  const worker: Pt = [tip + 28, Math.max(h.b + 46 * q, queue[1] + 28 * q)];
  const model: Pt = [Math.min(W * 0.37, worker[0] - 150), Math.max(h.b + (q < 0.95 ? 70 : 80) * q, worker[1] + 24 * q)];
  const east = compact ? names : Math.min(names, ix + 124 * k + (W - ix - 124 * k) * (snug ? 0.24 : 0.3));
  const west = (tip + 16 + ix - 122 * k) / 2 - (compact ? 10 : snug ? 26 : 34);
  const hint: Hint = compact ? { x: W - 24, y: queue[1] + 26, align: "end" } : { x: gate[0] - 34, y: gate[1] - 56, align: "end" };
  return {
    // It enters from the left edge, its cape beside the second sentence.
    headland: [
      [-90, h.t - 34],
      [W * 0.05, h.t - 44],
      [W * 0.15, h.t - 26],
      [W * 0.26, h.t - 46],
      [W * 0.36, h.t - 30],
      [h.r - 30, h.t - 4],
      [h.r + 48, v(0.12)],
      [h.r + 64, v(0.25)],
      [tip + 14, v(0.36)],
      [tip + 16, v(0.48)],
      [h.r + 54, v(0.6)],
      [h.r + 26, v(0.72)],
      [h.r + 24, v(0.85)],
      [h.r - 6, v(1.0)],
      [W * 0.33, h.b + 34 * q],
      [W * 0.22, h.b + 30 * q],
      [W * 0.12, h.b + 54 * q],
      [W * 0.04, h.b + 48 * q],
      [-90, h.b + 66 * q],
    ],
    island: [
      [-8, -142],
      [52, -122],
      [104, -72],
      [124, -6],
      [112, 62],
      [70, 116],
      [22, 150],
      [-34, 138],
      [-86, 104],
      [-122, 44],
      [-118, -30],
      [-84, -96],
    ],
    islandAt: [ix, iy],
    islandScale: k,
    list: [
      ["gateway", ...gate],
      ["auth", west, iy - (snug ? 150 : 106) * q],
      ["orders", east, iy - 66 * q],
      ["redis", east, iy + 74 * q],
      ["queue", ...queue],
      ["worker", ...worker],
      ["model", ...model],
    ],
    pool: { x: queue[0], y: queue[1], r: 40 * Math.min(1, q) },
    hint,
    hintBox: { l: hint.x - 216, t: hint.y, r: hint.x, b: hint.y + 46 },
    west,
    east: east + 5,
    trunk: [[gate[0] - 10, 72], [gate[0] - 3, (72 + gate[1]) / 2], gate],
    after: [queue, [queue[0] - 110, queue[1] + 34 * q], worker, [Math.min(W * 0.46, (worker[0] + model[0]) / 2), model[1] - 6 * q], model],
    out: [model, [W * 0.25, model[1] + 50 * q]],
    inflow: [0.3, 0.82, fold * 0.4],
    first: compact ? { pad: 60, slope: 50 } : { pad: 44, slope: 226 },
  };
}

function tallOpening({ W, fold, hero: h }: LandingBoxes): Opening {
  const s = Math.min(1.5, W / 390);
  const top = h.b + 34;
  const v = (f: number) => h.t + f * (h.b - h.t);
  const rim = Math.min(W - 16, h.r + 14);
  const small = W < 600;
  // On a phone the island lies to the left, so that the names in the right channel stand clear of it.
  const ix = small ? Math.min(W * 0.385, W - 206) : W * 0.5;
  const iy = top + 262;
  const k = small ? Math.min(0.88, W / 410) : Math.min(1.16, 0.86 + (s - 1) * 0.6);
  const lx = (ix - 94 * k) / 2;
  const rx = Math.min(small ? ix + 94 * k + 32 : (W + ix + 94 * k) / 2, W - 122);
  const gate: Pt = [ix + (small ? 24 : 14), top + 74];
  const queue: Pt = [ix, iy + 172];
  const worker: Pt = [W * 0.58, iy + 258];
  const model: Pt = [W * 0.3, iy + 316];
  const hint: Hint = { x: W * 0.05, y: iy + 248, align: "start" };
  return {
    headland: [
      [-90, h.t - 20],
      [rim * 0.2, h.t - 28],
      [rim * 0.5, h.t - 18],
      [rim * 0.8, h.t - 26],
      [rim - 26, h.t + 6],
      [rim - 6, v(0.12)],
      [rim + 4, v(0.3)],
      [rim - 2, v(0.5)],
      [rim + 4, v(0.7)],
      [rim - 10, v(0.9)],
      [rim - 16, v(1)],
      [rim * 0.78, h.b + 26],
      [rim * 0.54, h.b + 18],
      [rim * 0.32, h.b + 34],
      [rim * 0.12, h.b + 28],
      [-90, h.b + 44],
    ],
    island: [
      [-6, -104],
      [46, -92],
      [86, -48],
      [94, 6],
      [92, 58],
      [60, 98],
      [-6, 114],
      [-68, 96],
      [-98, 46],
      [-90, -26],
      [-56, -82],
    ],
    islandAt: [ix, iy],
    islandScale: k,
    list: [
      ["gateway", ...gate],
      ["auth", lx, small ? top + 104 : iy - 70],
      ["orders", rx, iy - 44],
      ["redis", rx, iy + 62],
      ["queue", ...queue],
      ["worker", ...worker],
      ["model", ...model],
    ],
    pool: { x: queue[0], y: queue[1], r: 26 },
    hint,
    hintBox: { l: hint.x, t: hint.y, r: hint.x + 118, b: hint.y + 40 },
    west: lx,
    east: rx,
    trunk: [[gate[0] + 7, top + 16], [gate[0] + 5, top + 44], gate],
    after: [queue, [queue[0] + 34, queue[1] + 48], worker, [W * 0.44, iy + 292], model],
    out: [model, [W * 0.17, fold - 40]],
    inflow: [0.25, 0.6, h.b],
    first: { pad: 71, slope: 51 },
  };
}

/* ---------- springs and locks ---------- */

/** A spring runs down beside its name and joins the river going the river's way. */
function brook(main: Route, [x, y]: Pt, n: number, wide: boolean): Route {
  const near = main.pts.reduce((a, b) => (Math.abs(b[1] - y) < Math.abs(a[1] - y) ? b : a));
  const fall = wide ? Math.min(170, 58 + Math.abs(near[0] - x) * 0.3) : 44;
  const end = main.pts.reduce((a, b) => (Math.abs(b[1] - y - fall) < Math.abs(a[1] - y - fall) ? b : a));
  const dx = end[0] - x;
  const sway = (wide ? 9 : 3) * (n % 2 ? 1 : -1);
  return route(
    spline(
      [
        [x, y],
        [x + dx * 0.05 + sway * 0.6, y + fall * 0.3],
        [x + dx * 0.3 - sway * 0.4, y + fall * 0.56],
        [x + dx * 0.66 + sway * 0.4, y + fall * 0.7],
        [x + dx * 0.92, y + fall * 0.87],
        end,
      ],
      false,
    ),
  );
}

function lock(main: Route, field: Field, W: number, [x, y]: Pt): Lock {
  const shore = (by: number) => {
    let at = x;
    while (at > 0 && at < W && sample(field, field.dist, at, y) > 0) at += by;
    return Math.min(W, Math.max(0, at));
  };
  // On a narrow page the left shore is the edge of the window: the post stands just inside it.
  return { x, y, l: Math.max(isWide() ? 0 : 9, shore(-1)), r: shore(1), s: nearest(main, [x, y]) };
}

/* ---------- the page ---------- */

interface Stop {
  p: Pt;
  /** Nothing takes its place. */
  hold?: boolean;
  /** Here the line begins or ends its way across the page. */
  turn?: boolean;
}

/** Where the page's line runs below the first screen: down the middle of the river, across it, and through every gauge a section has set. */
function mainStops(m: LandingBoxes, shores: (y: number) => [number, number], field: Field, out: Pt[]): Stop[] {
  const { W, fold, foot, lands, straits } = m;
  const wide = isWide();
  const stops: Stop[] = [];
  const mid = (y: number, k = 0.5): Pt => {
    const [l, r] = shores(y);
    // On a narrow page the line keeps to the margin, also between two lands, where the water is as wide as the page.
    if (!wide && !l && r === W) return [W < 600 ? 23 : 38, y];
    return [l + (r - l) * k, y];
  };
  const add = (...pts: Pt[]) => stops.push(...pts.map((p) => ({ p })));
  // The stretches of land with one river beside them, from top to bottom.
  const parts: { t: number; b: number; strait?: Box }[] = [];
  for (const b of [...lands.filter((l) => l.side !== "island"), ...(wide ? straits.map((s) => ({ ...s, strait: s })) : [])].sort((a, c) => a.t - c.t)) {
    const last = parts[parts.length - 1];
    if ("strait" in b) parts.push({ t: b.t, b: b.b, strait: b.strait });
    else if (last && !last.strait && (b.t < last.b || Math.abs(mid(b.t + 1)[0] - mid(last.b - 1)[0]) < W * 0.2)) last.b = Math.max(last.b, b.b);
    else parts.push({ t: b.t, b: b.b });
  }
  parts.forEach((part, i) => {
    const [prev, next] = [parts[i - 1], parts[i + 1]];
    if (part.strait) {
      const { l, r, t, b } = part.strait;
      const y = (t + b) / 2;
      const [, ch] = shores(t - 40);
      const mx = (r + 46 + W) / 2;
      add([ch * 0.45, y - 150], [ch * 0.58, y - 58], [ch * 0.86, y - 10]);
      // Four points in a row, so that the stretch between them is straight.
      stops.push(...[l - 8, l + 30, r - 30, r + 6].map((x): Stop => ({ p: [x, y], hold: true })));
      add([mx - 40, y + 16], [mx - 6, y + 70]);
      return;
    }
    const from = prev?.strait ? prev.b + 142 : part.t + 70;
    const to = next?.strait ? part.b - 260 : next ? part.b - 30 : foot - 60;
    if (!prev) add(wide ? [mid(part.t, 0.74)[0], part.t - 70] : [mid(part.t, 0.56)[0], part.t - 26]);
    if (prev && !prev.strait) {
      // Over the open water between two lands: where it is deepest.
      const [a, b] = [mid(prev.b - 1), mid(part.t + 1)];
      for (const f of Math.abs(a[0] - b[0]) > W * 0.3 ? [0.12, 0.35, 0.62, 0.88] : []) {
        const x = a[0] + (b[0] - a[0]) * f;
        let best = (prev.b + part.t) / 2;
        for (let y = prev.b; y <= part.t; y += 8) if (sample(field, field.dist, x, y) > sample(field, field.dist, x, best)) best = y;
        stops.push({ p: [x, best], turn: f === 0.12 || f === 0.88 });
      }
    }
    if (to <= from) {
      // A short land has one point beside it, and none when the straight river has just ended there.
      if (!prev?.strait) add(mid((part.t + part.b) / 2));
      return;
    }
    const n = Math.max(1, Math.round((to - from) / 320));
    for (let k = 0; k <= n; k++) add(mid(from + ((to - from) * k) / n, !wide ? 0.5 : k === n && next ? 0.46 : k % 2 ? 0.46 : 0.54));
  });
  const all: Stop[] = [...out.map((p) => ({ p })), ...stops];
  for (const p of m.ways) {
    // A gauge takes the place of the points around it.
    for (let i = all.length - 1; i > 0; i--) if (!all[i].hold && Math.abs(all[i].p[1] - p[1]) < (wide ? 120 : 90) && all[i].p[1] > fold) all.splice(i, 1);
    const at = all.findIndex((s, i) => i >= out.length && s.p[1] > p[1]);
    all.splice(at < 0 ? all.length : at, 0, { p, hold: true });
  }
  return all;
}

export function landingWorld(m: LandingBoxes, coarse = false): World {
  const { W, H, fold, keep, foot } = m;
  const wide = isWide();
  // Asked of the window, as isWide() is.
  const beside = innerWidth >= BESIDE;
  const o = beside ? wideOpening(m) : tallOpening(m);
  const h = m.hero;
  const banks = buildBanks({ W, H, top: fold, first: o.first, lands: m.lands, straits: m.straits, foot });
  const [ix, iy] = o.islandAt;
  const k = o.islandScale;
  const lands: Land[] = [
    { coast: survey(spline(o.headland, true), beside ? 7 : 3.4, 1), psi: 0 },
    {
      coast: survey(
        spline(
          o.island.map(([x, y]): Pt => [ix + x * k, iy + y * k]),
          true,
        ),
        beside ? 5 : 3.4,
        5,
      ),
      psi: beside ? 0.6 : 0.52,
    },
    ...banks.lands,
  ];
  const calm: Calm | undefined = banks.calm;

  const [c0, c1, full] = o.inflow;
  const edge = (x: number, y: number) => {
    if (y <= 0) return c0 + ((c1 - c0) * Math.max(0, Math.min(W, x))) / W;
    if (y > fold * 0.96) return banks.edge(x, y);
    if (x <= 0) return y < h.t ? Math.max(0, c0 * (1 - y / (h.t - (beside ? 30 : 0)))) : 0;
    if (x >= W) return y < full ? c1 + ((1 - c1) * y) / full : 1;
    return x / W;
  };
  const field = buildField(W, H, lands, edge, (wide ? 10 : 7) * (coarse ? 2 : 1), calm);

  const stops = mainStops(m, banks.shores, field, o.out);
  const main = layLine(
    field,
    byWater(
      field,
      stops.map((s) => s.p),
      // The slack water in the straight river is no obstacle.
      keep.filter((b) => b.t > fold && !m.straits.some((s) => b.t > s.t - 2 && b.b < s.b + 2)),
      !wide,
    ),
  );
  const { left, right } = ways(o.list, o.west, o.east);
  const after = route(spline(o.after, false));
  const trunk = route(spline(o.trunk, false));
  const { pool, hint, hintBox } = o;
  const poolBox = beside
    ? { l: pool.x - pool.r - 6, t: pool.y - pool.r * 0.8 - 4, r: pool.x + pool.r + 6, b: pool.y + pool.r * 0.8 + 4 }
    : { l: pool.x - pool.r - 4, t: pool.y - pool.r, r: pool.x + pool.r + 4, b: pool.y + pool.r };
  const isle = { l: ix - 90 * k, t: iy - 90 * k, r: ix + 90 * k, b: iy + 124 * k };
  const { gauges, boxes } = letter(
    o.list,
    [trunk.pts, left.pts, right.pts, after.pts, main.pts.slice(0, beside ? 120 : 60)],
    lands,
    [hintBox, isle],
    pool,
    W,
    !wide,
  );

  /* ---------- how far the line has come for a reader who has scrolled so far ---------- */
  const anchors: Anchor[] = [[fold * (wide ? 0.94 : 0.96), 0]];
  const pass = (y: number, s: number) => {
    const last = anchors[anchors.length - 1];
    if (y > last[0] + 1 && s > last[1] && y < H - fold * 0.1) anchors.push([y, s]);
  };
  const box = m.straits[0];
  let strait: World["strait"];
  if (box && wide) {
    const y = (box.t + box.b) / 2;
    strait = { upright: false, box, axis: y, from: nearest(main, [box.l, y]), to: nearest(main, [box.r, y]) };
  } else if (box) {
    const x = banks.shores((box.t + box.b) / 2)[1] / 2;
    strait = { upright: true, box, axis: x, from: nearest(main, [x, box.t]), to: nearest(main, [x, box.b]) };
  }
  const at = m.ways.map((p) => nearest(main, p));
  const marks: Anchor[] = [...m.ways.slice(0, -1), ...stops.filter((s) => s.turn).map((s) => s.p)].map((p) => [p[1], nearest(main, p)]);
  if (strait?.upright) marks.push([strait.box.t, strait.from], [strait.box.b, strait.to]);
  // The page passes the straight river while the request is timed along it.
  else if (strait) marks.push([strait.axis - innerHeight * 0.23, strait.from], [strait.axis + innerHeight * 0.17, strait.to]);
  marks.sort((a, b) => a[1] - b[1]).forEach(([y, s]) => pass(y, s));
  anchors.push([H - (wide ? fold * 0.1 : 120), main.total]);

  const mooring = main.pts.find((p) => p[1] >= m.moor && p[1] > fold);
  const [r0, r1]: Pt[] = [
    [-20, h.t - (beside ? 40 : 20)],
    [W + 20, full],
  ];
  const chart = drawChart({
    W,
    H,
    lands,
    field,
    calm,
    inflows: [
      [
        [...r0, 0],
        [-20, 0, c0],
        [0, -20, c0],
        [W, -20, c1],
        [...r1, 1],
      ],
      ...banks.inflows.slice(1),
    ],
    keep: [
      ...keep,
      ...boxes,
      hintBox,
      poolBox,
      ...(mooring && wide ? [{ l: mooring[0] - 14, t: mooring[1] - 18, r: mooring[0] + 72, b: mooring[1] + 22 }] : []),
    ],
    tight: !wide,
  });
  return {
    ...chart,
    hero: { bottom: fold, gauges, pool, hint, island: { x: ix, y: iy }, quiet: [...boxes, hintBox, poolBox], trunk, left, right, after },
    main,
    anchors,
    stops: at,
    strait,
    mooring,
    brooks: m.springs.map((p, i) => brook(main, p, i, wide)),
    locks: m.locks.map((p) => lock(main, field, W, p)),
  };
}
