/** The geometry of the chart: coasts, distance to shore, depth contours and one flow field. */
export type Pt = [number, number];

/* ---------- noise ---------- */
const SLOTS = 4096;
const seen = { x: new Int32Array(SLOTS).fill(1e9), y: new Int32Array(SLOTS), v: new Float64Array(SLOTS) };
/** A number for a corner of the grid, always the same one. Neighbouring points share their corners, so the last ones are kept. */
const hash = (x: number, y: number) => {
  const k = (Math.imul(x, 31) + Math.imul(y, 1009)) & (SLOTS - 1);
  if (seen.x[k] !== x || seen.y[k] !== y) {
    const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    seen.x[k] = x;
    seen.y[k] = y;
    seen.v[k] = n - Math.floor(n);
  }
  return seen.v[k];
};
/** Smooth value noise, -1..1. */
export function noise(x: number, y: number) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi) * (1 - u) + hash(xi + 1, yi) * u;
  const b = hash(xi, yi + 1) * (1 - u) + hash(xi + 1, yi + 1) * u;
  return (a * (1 - v) + b * v) * 2 - 1;
}
export const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/* ---------- curves ---------- */
/** Centripetal Catmull-Rom through the points, resampled at about `step` px. */
export function spline(points: Pt[], closed: boolean, step = 4): Pt[] {
  const n = points.length;
  const at = (i: number): Pt => {
    if (closed) return points[(i + n) % n];
    if (i < 0) return [2 * points[0][0] - points[1][0], 2 * points[0][1] - points[1][1]];
    if (i >= n) return [2 * points[n - 1][0] - points[n - 2][0], 2 * points[n - 1][1] - points[n - 2][1]];
    return points[i];
  };
  const out: Pt[] = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const k = (a: Pt, b: Pt) => Math.max(1e-3, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
    const t1 = k(p0, p1);
    const t2 = t1 + k(p1, p2);
    const t3 = t2 + k(p2, p3);
    const steps = Math.max(1, Math.round(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step));
    for (let s = 0; s < steps; s++) {
      const t = t1 + ((t2 - t1) * s) / steps;
      const mix = (a: Pt, b: Pt, ta: number, tb: number): Pt => {
        const f = (t - ta) / (tb - ta);
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      };
      const a1 = mix(p0, p1, 0, t1);
      const a2 = mix(p1, p2, t1, t2);
      const a3 = mix(p2, p3, t2, t3);
      out.push(mix(mix(a1, a2, 0, t2), mix(a2, a3, t1, t3), t1, t2));
    }
  }
  if (!closed) out.push(points[n - 1]);
  return out;
}

/** How calm the water is at a point, 0..1: where the river is pulled straight there are no bays and no eddies. */
export type Calm = (x: number, y: number) => number;
const ROUGH: Calm = () => 0;

/** Give a smooth coast the small irregular bays a surveyor would find. */
export function survey(poly: Pt[], amp: number, seed: number, calm = ROUGH): Pt[] {
  const n = poly.length;
  return poly.map(([x, y], i) => {
    const a = poly[(i + n - 2) % n];
    const b = poly[(i + 2) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const d = amp * (1 - calm(x, y)) * (0.9 * noise(x / 96 + seed, y / 96) + 0.55 * noise(x / 37 + seed, y / 37 + 9) + 0.24 * noise(x / 15, y / 15 + seed));
    return [x + (-(b[1] - a[1]) / len) * d, y + ((b[0] - a[0]) / len) * d];
  });
}

export const line = (pts: Pt[], closed = false) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("") + (closed ? "Z" : "");

/* ---------- field ---------- */
export interface Land {
  coast: Pt[];
  /** The value of the stream function on this land: 0 for the left bank, 1 for the right bank, between for an island. */
  psi: number;
}
export interface Field {
  x0: number;
  y0: number;
  h: number;
  nx: number;
  ny: number;
  /** Signed distance to the nearest shore: negative on land. */
  dist: Float32Array;
  psi: Float32Array;
}

const REACH = 190;

/**
 * The current is the steady flow between the banks: solve Laplace's equation for its stream function.
 * A grid of half the size finds the large shape, so that the fine one only has to settle the rest.
 */
function settle(psi: Float32Array, fixed: Uint8Array, nx: number, ny: number, times = 26) {
  if (nx > 48 && ny > 24) {
    // The last point of the small grid is always on the edge of the large one.
    const [mx, my] = [(nx >> 1) + 1, (ny >> 1) + 1];
    const p = new Float32Array(mx * my);
    const f = new Uint8Array(mx * my);
    for (let j = 0; j < my; j++)
      for (let i = 0; i < mx; i++) {
        const id = Math.min(ny - 1, j * 2) * nx + Math.min(nx - 1, i * 2);
        p[j * mx + i] = psi[id];
        f[j * mx + i] = fixed[id];
      }
    settle(p, f, mx, my, times + 34);
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const id = j * nx + i;
        if (fixed[id]) continue;
        const a = (j >> 1) * mx + (i >> 1);
        const right = i & 1 && (i >> 1) + 1 < mx ? 1 : 0;
        const down = j & 1 && (j >> 1) + 1 < my ? mx : 0;
        psi[id] = (p[a] + p[a + right] + p[a + down] + p[a + right + down]) / 4;
      }
  }
  for (let it = 0; it < times; it++) {
    const w = it < 4 ? 1 : 1.7;
    for (let j = 1; j < ny - 1; j++)
      for (let id = j * nx + 1, end = (j + 1) * nx - 1; id < end; id++)
        if (!fixed[id]) psi[id] += w * ((psi[id - 1] + psi[id + 1] + psi[id - nx] + psi[id + nx]) / 4 - psi[id]);
  }
}

export function buildField(W: number, H: number, lands: Land[], edge: (x: number, y: number) => number, h = 10, calm = ROUGH): Field {
  const pad = 4;
  const nx = Math.ceil(W / h) + pad * 2;
  const ny = Math.ceil(H / h) + pad * 2;
  const x0 = -pad * h;
  const y0 = -pad * h;
  const dist = new Float32Array(nx * ny).fill(REACH);
  const psi = new Float32Array(nx * ny).fill(0.5);
  const fixed = new Uint8Array(nx * ny);
  const r = Math.ceil(REACH / h);

  for (const land of lands) {
    for (let k = 0; k < land.coast.length; k++) {
      const [px, py] = land.coast[k];
      const ci = Math.round((px - x0) / h);
      const cj = Math.round((py - y0) / h);
      // Every point near the shore, ever fewer far from it: the far field is smooth.
      const reach = k % 3 ? 4 : k % 9 ? Math.min(r, 9) : r;
      for (let j = Math.max(0, cj - reach); j <= Math.min(ny - 1, cj + reach); j++) {
        const dy = y0 + j * h - py;
        for (let i = Math.max(0, ci - reach); i <= Math.min(nx - 1, ci + reach); i++) {
          const dx = x0 + i * h - px;
          const d = dx * dx + dy * dy;
          const id = j * nx + i;
          if (d < dist[id] * dist[id]) dist[id] = Math.sqrt(d);
        }
      }
    }
  }
  for (const land of lands) {
    const c = land.coast;
    for (let j = 0; j < ny; j++) {
      const y = y0 + j * h + 0.01;
      const xs: number[] = [];
      for (let k = 0; k < c.length; k++) {
        const a = c[k];
        const b = c[(k + 1) % c.length];
        if (a[1] > y !== b[1] > y) xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        for (let i = Math.max(0, Math.ceil((xs[k] - x0) / h)); i < nx && x0 + i * h <= xs[k + 1]; i++) {
          const id = j * nx + i;
          dist[id] = -Math.abs(dist[id]);
          psi[id] = land.psi;
          fixed[id] = 1;
        }
      }
    }
  }
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      if (i && j && i < nx - 1 && j < ny - 1) continue;
      const id = j * nx + i;
      if (fixed[id]) continue;
      psi[id] = edge(x0 + i * h, y0 + j * h);
      fixed[id] = 1;
    }
  settle(psi, fixed, nx, ny);
  // A real river is never that smooth.
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const id = j * nx + i;
      if (dist[id] <= 0) continue;
      const x = x0 + i * h;
      const y = y0 + j * h;
      psi[id] += (1 - calm(x, y)) * smooth(10, 120, dist[id]) * (0.021 * noise(x / 150, y / 150 + 3) + 0.008 * noise(x / 62 + 8, y / 62));
    }
  return { x0, y0, h, nx, ny, dist, psi };
}

export function sample(f: Field, a: Float32Array, x: number, y: number) {
  const gx = Math.min(f.nx - 1.001, Math.max(0, (x - f.x0) / f.h));
  const gy = Math.min(f.ny - 1.001, Math.max(0, (y - f.y0) / f.h));
  const i = Math.floor(gx);
  const j = Math.floor(gy);
  const u = gx - i;
  const v = gy - j;
  const id = j * f.nx + i;
  return (a[id] * (1 - u) + a[id + 1] * u) * (1 - v) + (a[id + f.nx] * (1 - u) + a[id + f.nx + 1] * u) * v;
}

/** The current at a point: along the lines of equal stream value. */
export function current(f: Field, x: number, y: number): Pt {
  const e = f.h * 0.8;
  const gx = (sample(f, f.psi, x + e, y) - sample(f, f.psi, x - e, y)) / (2 * e);
  const gy = (sample(f, f.psi, x, y + e) - sample(f, f.psi, x, y - e)) / (2 * e);
  return [-gy, gx];
}

/** Follow one stream value downstream. Points lie closer together where the water is slow. */
export function trace(f: Field, W: number, H: number, start: Pt, level: number, max = 2200): Pt[] {
  const pts: Pt[] = [];
  let [x, y] = start;
  for (let n = 0; n < max; n++) {
    pts.push([x, y]);
    const [vx, vy] = current(f, x, y);
    const v = Math.hypot(vx, vy);
    if (v < 1e-6) break;
    const step = Math.min(11, Math.max(4.5, 8 * Math.pow(v * 620, 0.4)));
    x += (vx / v) * step;
    y += (vy / v) * step;
    // Pull back to the line, so that small errors never add up.
    const err = level - sample(f, f.psi, x, y);
    const [wx, wy] = current(f, x, y);
    const w2 = wx * wx + wy * wy;
    if (w2 > 1e-9) {
      const k = Math.max(-3, Math.min(3, err / Math.sqrt(w2))) / Math.sqrt(w2);
      x += wy * k;
      y += -wx * k;
    }
    if (x < -30 || x > W + 30 || y < -30 || y > H + 30) break;
  }
  return pts;
}

/* ---------- contours ---------- */
/** Closed contour lines where `value` crosses `level`. */
export function contour(f: Field, value: (id: number) => number, level: number): Pt[][] {
  const { nx, ny, x0, y0, h } = f;
  const a = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) a[j * nx + i] = i && j && i < nx - 1 && j < ny - 1 ? value(j * nx + i) - level : -40;
  const next = new Map<number, number>();
  // Edge ids: 2*id is the edge to the right of the node, 2*id+1 the edge below it.
  for (let j = 0; j < ny - 1; j++)
    for (let i = 0; i < nx - 1; i++) {
      const id = j * nx + i;
      const tl = a[id] > 0;
      const tr = a[id + 1] > 0;
      const br = a[id + nx + 1] > 0;
      const bl = a[id + nx] > 0;
      const c = (tl ? 8 : 0) | (tr ? 4 : 0) | (br ? 2 : 0) | (bl ? 1 : 0);
      if (c === 0 || c === 15) continue;
      const T = 2 * id;
      const L = 2 * id + 1;
      const B = 2 * (id + nx);
      const R = 2 * (id + 1) + 1;
      const seg = (p: number, q: number) => next.set(p, q);
      switch (c) {
        case 1:
          seg(L, B);
          break;
        case 2:
          seg(B, R);
          break;
        case 3:
          seg(L, R);
          break;
        case 4:
          seg(R, T);
          break;
        case 5:
          seg(L, T);
          seg(R, B);
          break;
        case 6:
          seg(B, T);
          break;
        case 7:
          seg(L, T);
          break;
        case 8:
          seg(T, L);
          break;
        case 9:
          seg(T, B);
          break;
        case 10:
          seg(T, R);
          seg(B, L);
          break;
        case 11:
          seg(T, R);
          break;
        case 12:
          seg(R, L);
          break;
        case 13:
          seg(R, B);
          break;
        case 14:
          seg(B, L);
          break;
      }
    }
  const point = (e: number): Pt => {
    const id = e >> 1;
    const other = e & 1 ? id + nx : id + 1;
    const t = a[id] / (a[id] - a[other]);
    const x = x0 + (id % nx) * h;
    const y = y0 + Math.floor(id / nx) * h;
    return e & 1 ? [x, y + t * h] : [x + t * h, y];
  };
  const loops: Pt[][] = [];
  while (next.size) {
    const first = next.keys().next().value as number;
    const loop: Pt[] = [];
    let e: number | undefined = first;
    while (e !== undefined && next.has(e)) {
      loop.push(point(e));
      const n: number = next.get(e)!;
      next.delete(e);
      e = n;
    }
    if (loop.length >= 5) loops.push(loop);
  }
  return loops;
}
/** One smooth SVG path: quadratic curves through the midpoints, so that no grid is left to see. */
export const rounded = (loops: Pt[][]) =>
  loops
    .map((loop) => {
      const n = loop.length;
      const m = (i: number) => {
        const p = loop[i % n];
        const q = loop[(i + 1) % n];
        return `${((p[0] + q[0]) / 2).toFixed(1)} ${((p[1] + q[1]) / 2).toFixed(1)}`;
      };
      let d = `M${m(0)}`;
      for (let i = 1; i <= n; i++) d += `Q${loop[i % n][0].toFixed(1)} ${loop[i % n][1].toFixed(1)} ${m(i)}`;
      return `${d}Z`;
    })
    .join("");

/* ---------- routes ---------- */
/** A line with its running length, so that something can travel along it. */
export interface Route {
  pts: Pt[];
  len: Float32Array;
  total: number;
}
export function route(pts: Pt[]): Route {
  const len = new Float32Array(pts.length);
  for (let i = 1; i < pts.length; i++) len[i] = len[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return { pts, len, total: len[pts.length - 1] };
}
export function indexAt(r: Route, s: number) {
  let lo = 0;
  let hi = r.pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (r.len[mid] <= s) lo = mid;
    else hi = mid;
  }
  return lo;
}
export function pointAt(r: Route, s: number): Pt {
  const c = Math.min(r.total, Math.max(0, s));
  const i = indexAt(r, c);
  const j = Math.min(r.pts.length - 1, i + 1);
  const f = r.len[j] > r.len[i] ? (c - r.len[i]) / (r.len[j] - r.len[i]) : 0;
  return [r.pts[i][0] + (r.pts[j][0] - r.pts[i][0]) * f, r.pts[i][1] + (r.pts[j][1] - r.pts[i][1]) * f];
}
/** The points of the route between two lengths, both ends included. */
export const part = (r: Route, from: number, to: number): Pt[] => [
  pointAt(r, from),
  ...r.pts.filter((_, i) => r.len[i] > from && r.len[i] < to),
  pointAt(r, to),
];
/** The length along the route at the point nearest to p. */
export function nearest(r: Route, p: Pt) {
  let best = Infinity;
  let s = 0;
  r.pts.forEach((q, i) => {
    const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
    if (d < best) {
      best = d;
      s = r.len[i];
    }
  });
  return s;
}

/* ---------- a way over water ---------- */
/**
 * The shortest way from one point to another that never touches land: it keeps off the shores, and off anything `busy`.
 * `room` is how far from the shore it likes to be, in px: less where the river is narrow.
 */
export function waterWay(f: Field, from: Pt, to: Pt, busy: (x: number, y: number) => number, room = 62): Pt[] | undefined {
  const { nx, ny, h, x0, y0, dist } = f;
  const node = ([x, y]: Pt) => Math.round((y - y0) / h) * nx + Math.round((x - x0) / h);
  const at = (id: number): Pt => [x0 + (id % nx) * h, y0 + Math.floor(id / nx) * h];
  const start = node(from);
  const goal = node(to);
  const cost = new Float64Array(nx * ny).fill(Infinity);
  const shut = new Uint8Array(nx * ny);
  const low = Math.max(from[1], to[1]) + 260;
  const off = room * 0.26;
  const back = new Int32Array(nx * ny).fill(-1);
  const heap: [number, number][] = [[0, start]];
  const push = (v: [number, number]) => {
    let i = heap.push(v) - 1;
    while (i && heap[(i - 1) >> 1][0] > v[0]) {
      heap[i] = heap[(i - 1) >> 1];
      i = (i - 1) >> 1;
    }
    heap[i] = v;
  };
  const pop = () => {
    const first = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      let i = 0;
      for (let c = 1; c < heap.length; c = 2 * i + 1) {
        if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++;
        if (heap[c][0] >= last[0]) break;
        heap[i] = heap[c];
        i = c;
      }
      heap[i] = last;
    }
    return first;
  };
  cost[start] = 0;
  const [gx, gy] = at(goal);
  while (heap.length) {
    const [, id] = pop();
    if (id === goal) break;
    if (shut[id]) continue;
    shut[id] = 1;
    const [x, y] = at(id);
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++) {
        const to = id + dj * nx + di;
        if (to < 0 || to >= cost.length || shut[to]) continue;
        const px = x + di * h;
        const py = y + dj * h;
        if (px < 8 || px > x0 + (nx - 5) * h || py < 8 || py > low) continue;
        // Close to a shore only on the way out from it.
        if (dist[to] < off && dist[to] <= dist[id]) continue;
        const c = cost[id] + Math.hypot(di, dj) * h * (1 + 5 * (1 - smooth(room * 0.42, room, dist[to])) + busy(px, py));
        if (c >= cost[to]) continue;
        cost[to] = c;
        back[to] = id;
        push([c + Math.hypot(px - gx, py - gy), to]);
      }
  }
  if (back[goal] < 0) return;
  let pts: Pt[] = [to];
  for (let id = back[goal]; id !== start && id >= 0; id = back[id]) pts.push(at(id));
  pts.push(from);
  pts.reverse();
  // Take the steps of the grid out, but never over land.
  for (let n = 0; n < 40; n++)
    pts = pts.map((p, i): Pt => {
      if (!i || i === pts.length - 1) return p;
      const q: Pt = [(pts[i - 1][0] + p[0] * 2 + pts[i + 1][0]) / 4, (pts[i - 1][1] + p[1] * 2 + pts[i + 1][1]) / 4];
      return sample(f, dist, ...q) > Math.min(off, sample(f, dist, ...p)) ? q : p;
    });
  return spline(pts, false);
}
