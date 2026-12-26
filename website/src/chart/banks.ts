/** The land around what a page says: banks along its sides, islands, and land from side to side. Everything follows the measured boxes. */
import { smooth, spline, survey, type Calm, type Land, type Pt } from "./geo";
import type { Box, Inflow } from "./chart";

/** Which side of the page the land belongs to: the river runs along the other one. */
export type Side = "right" | "left" | "full" | "island";
export interface LandBox extends Box {
  side: Side;
  /** Keep water between this land and the one above it on the same side. */
  apart?: boolean;
}
/** A page has room for a river in either margin. The same question as the style sheet's: it counts the scrollbar and the reader's own text size. */
export const isWide = () => matchMedia("(width >= 75rem)").matches;

/** How much land there is above or below a text: `pad` px at the river's end, and `slope` px more at the edge of the page. */
export interface Edge {
  pad: number;
  slope: number;
}
interface Ground {
  W: number;
  H: number;
  /** Where the water at the top ends: no land is drawn above it. */
  top: number;
  /** The first land's upper edge, where a page sets it itself. */
  first?: Edge;
  lands: LandBox[];
  /** Where the river is pulled straight: the box is the water itself. */
  straits: Box[];
  /** Where the water at the bottom begins. Without it the last land runs on to the end of the page. */
  foot?: number;
}
interface Banks {
  lands: Land[];
  calm?: Calm;
  /** The two shores of the river at a height: 0 and W where it is as wide as the page. */
  shores: (y: number) => [left: number, right: number];
  /** The stream function along the left and the right edge of the page. */
  edge: (x: number, y: number) => number;
  inflows: Inflow[];
}

const clamp = (a: number, x: number, b: number) => Math.min(b, Math.max(a, x));
const mix = (table: Pt[], u: number) => {
  for (let i = 1; i < table.length; i++) {
    const [u0, k0] = table[i - 1];
    const [u1, k1] = table[i];
    if (u <= u1) return k0 + ((k1 - k0) * Math.max(0, u - u0)) / (u1 - u0);
  }
  return 1;
};

/** The upper edge of a bank, from the river (0) to the edge of the page (1): how much of its slope it has climbed. */
const RISE: Pt[] = [
  [0, 0],
  [0.145, 0.15],
  [0.274, 0.23],
  [0.415, 0.434],
  [0.58, 0.46],
  [0.72, 0.664],
  [0.836, 0.717],
  [0.93, 0.947],
  [1, 1],
];
const RISE_AT = { wide: [1, 0.93, 0.836, 0.72, 0.58, 0.415, 0.274, 0.145], narrow: [1, 0.78, 0.51, 0.26] };
/** The small bays of a lower edge, in px. */
const FALL: Record<"wide" | "narrow", Pt[]> = {
  wide: [
    [0.227, -14],
    [0.425, -26],
    [0.624, 2],
    [0.8, -18],
    [1, 4],
  ],
  narrow: [
    [0.36, -8],
    [0.7, -18],
    [1, -6],
  ],
};

/** The bays of the coast beside a text `h` px high: how far down, and how far out. */
function bays(h: number): Pt[] {
  if (h < 140) return [[h / 2, -6]];
  if (h < 460)
    return [
      [h * 0.28, -8],
      [h * 0.72, 9],
    ];
  const out: Pt[] = [
    [90, -8],
    [Math.min(220, h * 0.42), 14],
  ];
  if (h >= 760) {
    const n = Math.max(1, Math.round((h - 550) / 420));
    for (let i = 1; i <= n; i++) out.push([220 + ((h - 550) * i) / (n + 1), i % 2 ? -14 : 9]);
    out.push([h - 330, 12]);
  }
  out.push([h - 190, -6], [h - 80, -2]);
  return out;
}

/** One stretch of land. Its boxes are turned so that the river is always on their left: a left bank is a right bank seen in a mirror. */
interface Bank {
  left: boolean;
  /** Runs from side to side. */
  across: boolean;
  boxes: Box[];
  t: number;
  b: number;
  psi: number;
  /** How far its coast runs up and down beyond its text. */
  high: number;
  low: number;
}

export function buildBanks({ W, H, top, first, lands, straits, foot }: Ground): Banks {
  const wide = isWide();
  const gap = wide ? 64 : W < 600 ? 14 : 22;
  const size = wide ? "wide" : "narrow";
  const sway = wide ? 1 : 0.28;
  const turned = (b: Box, left: boolean): Box => (left ? { ...b, l: W - b.r, r: W - b.l } : { ...b });
  /** Where the coast stands beside a turned box. */
  const coast = (b: Box) => b.l - gap;

  // On a narrow page there is one river, down the left margin, if the text leaves room for it.
  const side = (b: LandBox): Side => {
    if (b.side === "full") return "full";
    if (b.side === "island" && b.l - gap >= 8 && b.r + gap <= W - 8) return "island";
    if (wide) return b.side === "island" ? "full" : b.side;
    return b.l < gap + 14 ? "full" : "right";
  };
  const all = lands.map((b) => ({ ...b, side: side(b) })).sort((a, b) => a.t - b.t);

  /* ---------- which boxes stand on one bank ---------- */
  const banks: Bank[] = [];
  const islands = all.filter((b) => b.side === "island");
  for (const left of [false, true]) {
    let bank: Bank | undefined;
    const others = [...all.filter((b) => b.side !== "island" && (b.side === "left") !== left), ...(wide ? straits : [])].map((b) => turned(b, left));
    for (const raw of all) {
      if (raw.side === "island" || (raw.side === "left") !== left) continue;
      const box = turned(raw, left);
      if (raw.side === "full") box.l = -120;
      const last = bank?.boxes[bank.boxes.length - 1];
      const between = last && others.some((o) => o.t < box.t && o.b > last.b && o.r + gap > Math.max(coast(last), coast(box)));
      if (bank && last && !raw.apart && !between) {
        if (Math.abs(last.l - box.l) < 8) {
          last.l = Math.min(last.l, box.l);
          last.b = Math.max(last.b, box.b);
        } else bank.boxes.push(box);
        bank.across &&= raw.side === "full";
        bank.b = Math.max(bank.b, box.b);
      } else banks.push((bank = { left, across: raw.side === "full", boxes: [box], t: box.t, b: box.b, psi: left ? 0 : 1, high: box.t, low: box.b }));
    }
  }
  banks.sort((a, b) => a.t - b.t);
  // Between two lands from side to side the water runs across, first one way and then the other.
  const lone = (a: Bank, b: Bank) => !banks.some((c) => c !== a && c !== b && c.t < b.t && c.b > a.b);
  banks.forEach((b, i) => {
    const a = banks[i - 1];
    if (b.across && a?.across && lone(a, b)) b.psi = 1 - a.psi;
  });

  /* ---------- the calm of the straight river ---------- */
  const above = (s: Box) => banks.findLast((b) => !b.left && b.t < s.t);
  const below = (s: Box) => banks.find((b) => b.left && b.t >= s.t);
  const calms = straits.map((s): Calm => {
    if (!wide) return (_, y) => smooth(s.t - 110, s.t - 30, y) * (1 - smooth(s.b + 20, s.b + 90, y));
    const upper = above(s);
    const ch = upper ? coast(upper.boxes[upper.boxes.length - 1]) : s.l - gap;
    const y0 = (s.t + s.b) / 2;
    const half = (s.b - s.t) / 2;
    return (x, y) => smooth(ch - 10, s.l - 4, x) * (1 - smooth(s.r + 10, s.r + 66, x)) * (1 - smooth(half + 14, half + 70, Math.abs(y - y0)));
  });
  const calm: Calm | undefined = calms.length ? (x, y) => calms.reduce((c, f) => Math.max(c, f(x, y)), 0) : undefined;

  /* ---------- how much room there is above and below ---------- */
  const solid = [
    ...banks.map((b) => ({ t: b.t, b: b.b, left: b.left, l: Math.min(...b.boxes.map(coast)) })),
    ...islands.map((b) => ({ ...b, left: undefined })),
  ];
  const edge = (bank: Bank, down: boolean): Edge | undefined => {
    const mine = Math.min(...bank.boxes.map(coast));
    let room = Infinity;
    let same = false;
    for (const o of solid) {
      const d = down ? o.t - bank.b : bank.t - o.b;
      if (d < 0 || d >= room || (o.t === bank.t && o.b === bank.b)) continue;
      // Land on the other side that leaves the river room beside it is not in the way.
      if (o.left !== undefined && o.left !== bank.left && W - o.l + 40 < mine) continue;
      room = d;
      same = o.left === undefined || o.left === bank.left || bank.across;
    }
    if (room === Infinity) {
      if (!down) {
        if (first) return first;
        const pad = clamp(24, (bank.t - top) * 0.45, 46);
        return { pad, slope: clamp(0, bank.t - top - pad - 10, bank.across ? 0 : wide ? 110 : 34) };
      }
      return foot === undefined ? undefined : { pad: foot - bank.b, slope: 0 };
    }
    const pad = clamp(24, room * 0.13, 46);
    const water = wide ? clamp(100, room * 0.45, 220) : clamp(44, room * 0.5, 130);
    return { pad, slope: clamp(0, room - 2 * pad - water, wide ? 240 : 60) * (bank.across ? 0 : same ? 0.35 : 1) };
  };

  /* ---------- the coasts ---------- */
  const drawn: Land[] = banks.map((bank, n) => {
    const X = (x: number) => (bank.left ? W - x : x);
    const pts: Pt[] = [];
    const head = bank.boxes[0];
    const tail = bank.boxes[bank.boxes.length - 1];
    const e0 = coast(head);
    const e1 = coast(tail);
    const strait = wide ? straits.find((s) => (bank.left ? below(s) : above(s)) === bank) : undefined;

    // The upper edge, from the edge of the page to the river.
    const up = edge(bank, false)!;
    if (strait && bank.left) {
      const upper = above(strait);
      const ch = upper ? coast(upper.boxes[upper.boxes.length - 1]) : strait.l - gap;
      const yr = (strait.t + strait.b) / 2;
      const right = strait.r + 46;
      // This land begins below the river's bend and is flat along the straight river. These points are not turned.
      const flat = [ch + 40, ch + 100, ch + 180, W * 0.42, W * 0.58, W * 0.74].filter((x, i) => i < 3 || (x > ch + 220 && x < right - 100));
      const bend: Pt[] = [
        [-90, yr - 70],
        [W * 0.015, yr - 28],
        [ch * 0.34, yr + 36],
        [ch * 0.74, strait.b - 6],
        ...flat.map((x): Pt => [x, strait.b]),
        [right - 74, strait.b],
        [right - 22, strait.b + 16],
        [right + 4, strait.b + 74],
      ];
      pts.push(...bend.map(([x, y]): Pt => [W - x, y]));
    } else {
      const dx = wide ? 34 : 20;
      const round = wide ? clamp(30, up.pad - 40, 60) : 22;
      for (const u of RISE_AT[size]) {
        const x = u === 1 ? W + 90 : e0 + u * (W - e0);
        if (x - e0 > dx + 30) pts.push([x, bank.t - up.pad - up.slope * mix(RISE, u)]);
      }
      pts.push([e0 + dx, bank.t - up.pad + round]);
      bank.high = bank.t - up.pad + round;
    }

    // The coast itself.
    bank.boxes.forEach((b, i) => {
      const t = strait && bank.left && !i ? strait.b : b.t;
      const h = (strait && !bank.left && b === tail ? strait.t : b.b) - t;
      for (const [dy, dx] of bays(h)) {
        const y = t + dy;
        if (strait && bank.left && !i && dy < 100) continue;
        pts.push([coast(b) + dx * sway * (1 - (wide ? 0 : (calm?.(0, y) ?? 0))), y]);
      }
    });

    // The lower edge, back to the edge of the page.
    if (strait && !bank.left) {
      pts.push([e1 + 16, strait.t - 22]);
      bank.low = strait.t;
      for (const x of [e1 + 58, e1 + 100, e1 + 180]) pts.push([x, strait.t]);
      for (const f of [0.42, 0.58, 0.74, 0.88]) if (W * f > e1 + 220) pts.push([W * f, strait.t]);
      pts.push([W + 90, strait.t]);
    } else {
      const down = edge(bank, true);
      bank.low = H;
      if (!down) pts.push([e1 - 14, H + 90], [W + 90, H + 90]);
      else {
        const level = bank.b + down.pad;
        const round = wide ? clamp(30, down.pad - 40, 60) : 24;
        const dx = wide ? round + 2 : 24;
        pts.push([e1 + dx, level - round]);
        bank.low = level - round;
        for (const [u, dy] of FALL[size]) {
          const x = u === 1 ? W + 90 : e1 + u * (W - e1);
          if (x - e1 > dx + 30) pts.push([x, level + down.slope * mix(RISE, u) + dy * Math.min(1, down.pad / 70)]);
        }
      }
    }
    return {
      coast: survey(
        spline(
          pts.map(([x, y]): Pt => [X(x), y]),
          true,
        ),
        wide ? 7 : 3.4,
        n * 4 + 3,
        calm,
      ),
      psi: bank.psi,
    };
  });

  const shores = (y: number): [number, number] => {
    const out: [number, number] = [0, W];
    for (const bank of banks) {
      if (y < bank.high || y > bank.low) continue;
      const box = bank.boxes.findLast((b) => b.t <= y) ?? bank.boxes[0];
      if (bank.left) out[0] = Math.max(out[0], W - coast(box));
      else out[1] = Math.min(out[1], coast(box));
    }
    return out;
  };

  /* ---------- islands ---------- */
  const isles = islands.map((b, n): Land => {
    const [x, y] = [(b.l + b.r) / 2, (b.t + b.b) / 2];
    const pad = wide ? 40 : 12;
    // A rounded box holds its text's corners when it is about a fifth larger.
    const [rx, ry] = [((b.r - b.l) / 2) * 1.16 + pad, ((b.b - b.t) / 2) * 1.16 + pad];
    const round = [1, 1.03, 0.98, 1.02, 1, 1.04, 0.99, 1.01, 1.03, 0.98, 1.02, 1, 1.03, 0.99];
    const pts = round.map((k, i): Pt => {
      const a = (i / round.length) * Math.PI * 2 + 0.2;
      const p = (v: number) => Math.sign(v) * Math.abs(v) ** 0.56;
      return [clamp(10, x + rx * k * p(Math.cos(a)), W - 10), y + ry * k * p(Math.sin(a))];
    });
    const [l, r] = shores(y);
    return { coast: survey(spline(pts, true), wide ? 5 : 3.4, n * 5 + 5, calm), psi: clamp(0.12, (b.l - l) / Math.max(1, b.l - l + (r - b.r)), 0.88) };
  });

  /* ---------- the current at the edges of the page ---------- */
  const inflows: Inflow[] = [
    [
      [0, -20, 0],
      [W, -20, 1],
    ],
  ];
  /** [y0, value, y1, value]: where an edge is not simply a bank of its own. */
  const ramps: { right: boolean; y0: number; v0: number; y1: number; v1: number }[] = [];
  const across = banks.filter((b) => b.boxes.some((x) => x.l < 0));
  const REST = [0, 1];
  across.forEach((b, i) => {
    const next = across[i + 1];
    const prev = across[i - 1];
    const joined = next && lone(b, next);
    for (const right of [false, true]) {
      const rest = REST[+right];
      if (!(prev && lone(prev, b)) && b.psi !== rest) ramps.push({ right, y0: b.t - Math.min(260, (b.t - top) * 0.8), v0: rest, y1: b.t - 10, v1: b.psi });
      if (joined ? next.psi !== b.psi : b.psi !== rest) {
        const y0 = b.b + 10;
        const y1 = joined ? next.t - 10 : b.b + Math.min(260, ((next?.t ?? foot ?? H) - b.b) * 0.8 + 60);
        const v1 = joined ? next.psi : rest;
        ramps.push({ right, y0, v0: b.psi, y1, v1 });
        // The current runs in where its value falls down the left edge, or grows down the right one.
        const x = right ? W + 20 : -20;
        const ends: Inflow = [
          [x, y0, b.psi],
          [x, y1, v1],
        ];
        if (right === v1 > b.psi) inflows.push(ends.sort((p, q) => p[2] - q[2]));
      }
    }
  });
  const edgeAt = (x: number, y: number) => {
    if (y <= 0 || y >= H) return clamp(0, x / W, 1);
    const right = x >= W / 2;
    const r = ramps.find((q) => q.right === right && y >= q.y0 && y <= q.y1);
    return r ? r.v0 + ((r.v1 - r.v0) * (y - r.y0)) / (r.y1 - r.y0) : REST[+right];
  };
  return { lands: [...drawn, ...isles], calm, shores, edge: edgeAt, inflows };
}
