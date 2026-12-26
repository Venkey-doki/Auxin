/** Draws what moves: the current, and the one request with the line it leaves. One canvas, always a little taller than the window. */
import { HOPS, TOTAL_MS, WAIT as QUEUED } from "../content/request";
import { isWide } from "./banks";
import { shade, SHADES, type Stream } from "./chart";
import { indexAt, nearest, pointAt, route, sample, trace, waterWay, type Pt, type Route } from "./geo";
import type { World } from "./landing";
import { chase, reach } from "./progress";

export interface Events {
  start: () => void;
  pass: (id: string) => void;
  wait: (waiting: boolean) => void;
  /** The time the request has reached, in its own ms. It only ever grows within one request. */
  time: (ms: number) => void;
  done: () => void;
  /** How far the request has come on the page line, in px along the main route. */
  main: (s: number) => void;
}

const MARGIN = 170;
const CHALK = "233,231,225";
const PAPER = "239,236,228";
const INK = "28,29,31";
const OK = "#3fb950";

/** How long the parts of a run take on screen, in seconds. */
const ROUND = 2.7;
const WAIT = 2;
const OUT = 0.65;
const CALL = 0.75;
const WORK = 1.5;
/** Where a finished request rests on the page line until the reader scrolls on. */
const REST = 64;
/** How much faster the run is for a reader who scrolls on. Once its queue is out of sight, it is over. */
const HURRY = 6;

interface Run {
  /** Where the water was touched. */
  touch: Pt;
  approach: Route;
  /** Seconds the approach takes. */
  A: number;
  t: number;
  /** What happens when, in order. */
  cues: [number, () => void][];
  /** Screen seconds against the request's own ms. */
  clock: [number, number][];
}
interface Gone {
  run: Run;
  since: number;
}

export class Engine {
  private ctx: CanvasRenderingContext2D;
  private raf = 0;
  private last = 0;
  private clock = 0;
  private top = 0;
  private vh = 0;
  private dpr = 1;
  private pointer = { x: -999, y: -999, tx: -999, ty: -999, force: 0, on: false };
  /** A request was let go and is still in the first screen. */
  underway = false;
  /** There is one request. The one it replaced only fades. */
  private run?: Run;
  private gone: Gone[] = [];
  private drifts: { way: Route; t: number }[] = [];
  private sMain = 0;
  /** How far an earlier request had drawn the page line. */
  private drawn = 0;
  private marks: Record<string, number> = {};
  private timers: number[] = [];
  /** The spring that is lit, and since when. */
  private lit = { i: -1, since: 0 };
  /** How many lock gates stand open, and how much of the water below each one runs. */
  private runs: number[];
  private seen?: { lo: number; list: { s: Stream; from: number; to: number }[] };

  constructor(
    private canvas: HTMLCanvasElement,
    private host: HTMLElement,
    private world: World,
    private on: Events,
    private reduce: boolean,
    /** The request has been through the first screen and is on the page line. */
    public arrived = false,
    private open = Infinity,
  ) {
    this.ctx = canvas.getContext("2d")!;
    this.runs = world.locks.map((_, i) => (i < open ? 1 : 0));
    const { gauges, left, right, after } = world.hero;
    for (const [r, ids] of [
      [left, ["auth"]],
      [right, ["orders", "redis"]],
      [after, ["worker"]],
    ] as const)
      for (const id of ids) {
        const g = gauges.find((x) => x.id === id)!;
        this.marks[id] = nearest(r, [g.x, g.y]) / r.total;
      }
    if (arrived) this.sMain = Math.max(REST, this.targetMain());
    this.resize();
    addEventListener("resize", this.resize);
    addEventListener("scroll", this.scrolled, { passive: true });
    document.addEventListener("visibilitychange", this.wake);
    if (!reduce) {
      host.addEventListener("pointermove", this.move);
      host.addEventListener("pointerleave", this.leave);
    }
    this.on.main(this.sMain);
    this.wake();
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.raf = -1;
    this.timers.forEach(clearTimeout);
    removeEventListener("resize", this.resize);
    removeEventListener("scroll", this.scrolled);
    document.removeEventListener("visibilitychange", this.wake);
    this.host.removeEventListener("pointermove", this.move);
    this.host.removeEventListener("pointerleave", this.leave);
  }

  /** Let a request go: at a point on the water, or at the head of the river. */
  release(from?: Pt) {
    this.on.start();
    this.underway = true;
    // Without movement the first one is there at once.
    if (this.reduce) return this.arrived ? this.tell() : this.settle();
    if (this.run) this.gone.push({ run: this.run, since: this.clock });
    this.drawn = Math.max(this.drawn, this.sMain);
    this.sMain = 0;
    this.arrived = false;
    this.on.main(0);
    const approach = (from && this.approach(from)) ?? this.world.hero.trunk;
    this.run = this.plan(approach, from ?? approach.pts[0]);
    this.wake();
  }

  /** Further down the page a drop only drifts on with the current. */
  drift(from: Pt) {
    if (this.reduce) return;
    const { field, W, H } = this.world;
    const pts = trace(field, W, H, from, sample(field, field.psi, ...from), 90);
    if (pts.length > 2) this.drifts.push({ way: route(pts), t: 0 });
  }

  /** Light one spring's way down to the river. */
  light(i: number) {
    if (i === this.lit.i) return;
    this.lit = { i, since: this.clock };
    if (this.reduce) this.draw();
  }
  /** The first `n` gates stand open. The request waits at the next one, and below it nothing runs. */
  gates(n: number) {
    this.open = n;
    if (!this.reduce) return;
    if (this.arrived) this.on.main((this.sMain = this.targetMain()));
    this.draw();
  }

  /** From where the water was touched to the gateway: over water only, round the island by the nearer channel. */
  private approach(from: Pt) {
    const { field, hero } = this.world;
    const g = hero.gauges[0];
    // Beside the request's own route rather than on it, or it would seem to run backwards.
    const own = [hero.left, hero.right].flatMap((r) => r.pts.filter((_, i) => i % 4 === 0));
    const pts = waterWay(field, from, [g.x, g.y], (x, y) => {
      const named = hero.quiet.some((b) => x > b.l - 6 && x < b.r + 6 && y > b.t - 6 && y < b.b + 6);
      return (named ? 4 : 0) + (own.some((p) => Math.abs(p[0] - x) < 24 && Math.abs(p[1] - y) < 24) ? 2.5 : 0);
    });
    return pts && route(pts);
  }

  private plan(approach: Route, touch: Pt): Run {
    const A = Math.min(1.9, Math.max(0.35, approach.total / 420));
    const at = (id: string) => HOPS.find((h) => h.id === id)!.at;
    const pool = A + ROUND;
    const out = pool + WAIT;
    const worker = out + OUT;
    const model = worker + CALL;
    const end = model + WORK;
    const pass = (id: string) => () => this.on.pass(id);
    const round = ["auth", "orders", "redis"].map((id) => [A + ROUND * this.marks[id], id] as const).sort((a, b) => a[0] - b[0]);
    return {
      touch,
      approach,
      A,
      t: 0,
      cues: [
        [A, pass("gateway")],
        ...round.map(([t, id]): [number, () => void] => [t, pass(id)]),
        [pool, pass("queue")],
        [pool, () => this.on.wait(true)],
        [out, () => this.on.wait(false)],
        [worker, pass("worker")],
        [model, pass("model")],
        [
          end,
          () => {
            this.arrived = true;
            this.underway = false;
            this.run = undefined;
            this.on.done();
          },
        ],
      ],
      clock: [
        [A, 0],
        ...round.map(([t, id]): [number, number] => [t, at(id)]),
        [pool, at("queue")],
        [pool + 0.04, QUEUED.from],
        [out, at("worker")],
        [worker, at("worker")],
        [model, at("model")],
        [end, TOTAL_MS],
      ],
    };
  }

  /** Everything lit, the time told, the request on its way down the page. */
  private settle() {
    HOPS.forEach((h) => this.on.pass(h.id));
    this.arrived = true;
    this.underway = false;
    this.sMain = Math.max(REST, this.targetMain());
    this.on.main(this.sMain);
    this.on.done();
    this.draw();
  }

  /** Without movement: the readings go out, and come back one after another. */
  private tell() {
    this.timers.forEach(clearTimeout);
    this.arrived = false;
    this.draw();
    this.timers = HOPS.map((h, i) =>
      window.setTimeout(
        () => {
          this.on.pass(h.id);
          this.on.time(h.at);
        },
        120 * (i + 1),
      ),
    );
    this.timers.push(window.setTimeout(() => this.settle(), 120 * (HOPS.length + 1)));
  }

  private resize = () => {
    this.dpr = Math.min(2, devicePixelRatio || 1);
    this.vh = innerHeight;
    const h = Math.min(this.world.H, this.vh + MARGIN * 2);
    this.canvas.width = Math.round(this.world.W * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.canvas.style.width = `${this.world.W}px`;
    this.canvas.style.height = `${h}px`;
    this.seen = undefined;
    this.draw();
  };
  private scrolled = () => {
    if (this.reduce) this.draw();
  };
  private move = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    const r = this.host.getBoundingClientRect();
    const p = this.pointer;
    p.tx = e.clientX - r.left;
    p.ty = e.clientY - r.top;
    if (!p.on) [p.x, p.y] = [p.tx, p.ty];
    p.on = sample(this.world.field, this.world.field.dist, p.tx, p.ty) > 0;
  };
  private leave = () => (this.pointer.on = false);
  private wake = () => {
    if (this.reduce) return this.draw();
    if (!document.hidden && this.raf === 0) {
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.frame);
    }
  };
  private frame = (now: number) => {
    if (this.raf === -1) return;
    if (document.hidden) {
      this.raf = 0;
      return;
    }
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.clock += dt;
    this.step(dt);
    this.draw();
    this.raf = requestAnimationFrame(this.frame);
  };

  private targetMain() {
    const { anchors, main } = this.world;
    const shut = this.world.locks[this.open];
    const most = shut ? shut.s - (isWide() ? 54 : 27) : main.total;
    if (this.reduce) return most;
    return scrollY < 40 ? 0 : Math.min(most, reach(anchors, main.total, this.vh));
  }

  private step(dt: number) {
    const p = this.pointer;
    const e = 1 - Math.exp(-dt * 9);
    p.x += (p.tx - p.x) * e;
    p.y += (p.ty - p.y) * e;
    p.force += ((p.on ? 1 : 0) - p.force) * (1 - Math.exp(-dt * 5));

    const before = this.sMain;
    const run = this.run;
    if (run) {
      if (scrollY > this.world.hero.pool.y) run.t = Infinity;
      else run.t += dt * (this.targetMain() > 1 ? HURRY : 1);
      const k = run.clock.findIndex(([t]) => t > run.t);
      if (k > 0) {
        const [[t0, m0], [t1, m1]] = [run.clock[k - 1], run.clock[k]];
        this.on.time(m0 + ((m1 - m0) * (run.t - t0)) / (t1 - t0));
      }
      while (run.cues.length && run.cues[0][0] <= run.t) run.cues.shift()![1]();
      // While the model answers, the request moves on to the page line.
      const w = Math.min(1, (run.t - this.lineAt(run)) / WORK);
      if (w > 0) this.sMain = REST * (1 - (1 - w) ** 2);
    } else if (this.arrived) {
      this.sMain = chase(this.sMain, Math.max(REST, this.targetMain()), dt);
      if (this.sMain >= this.drawn) this.drawn = 0;
    }
    if (before !== this.sMain) this.on.main(this.sMain);

    this.runs = this.runs.map((r, i) => (i < this.open ? Math.min(1, r + dt / 1.1) : Math.max(0, r - dt / 0.5)));
    this.gone = this.gone.filter((g) => this.clock - g.since < 0.25);
    this.drifts.forEach((d) => (d.t += dt));
    this.drifts = this.drifts.filter((d) => d.t * 235 < d.way.total);
  }
  private lineAt = (run: Run) => run.A + ROUND + WAIT + OUT + CALL;

  /* ---------- drawing ---------- */
  private draw() {
    const { ctx, world, dpr } = this;
    const h = this.canvas.height / dpr;
    this.top = Math.max(0, Math.min(world.H - h, scrollY - this.host.offsetTop - MARGIN));
    this.canvas.style.transform = `translateY(${this.top}px)`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, -this.top * dpr);
    ctx.clearRect(0, this.top, world.W, h);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    this.currents(h);
    if (this.top < world.hero.bottom) this.request();
    this.brooks(h);
    this.pageLine();
    for (const { way, t } of this.drifts) {
      const s = t * 235;
      if (t < 0.7) this.ripple(way.pts[0], t / 0.7);
      this.streak(way, s, Math.min(1, (way.total - s) / 140), Math.min(96, s), false);
    }
  }

  /** The stretches of the current that are in the window: on a long page most of it is not. */
  private near(lo: number, hi: number) {
    if (this.seen && Math.abs(this.seen.lo - lo) < 60) return this.seen.list;
    const list: { s: Stream; from: number; to: number }[] = [];
    for (const s of this.world.streams) {
      if (s.bottom < lo - 60 || s.top > hi + 60) continue;
      let from = -1;
      for (let i = 0; i < s.n + 16; i += 16) {
        const y = s.y[Math.min(s.n - 1, i)];
        // Sixteen points are never further apart than this.
        const near = i < s.n && y > lo - 250 && y < hi + 250;
        if (near && from < 0) from = i;
        else if (!near && from >= 0) {
          list.push({ s, from, to: Math.min(s.n, i) });
          from = -1;
        }
      }
    }
    this.seen = { lo, list };
    return list;
  }

  private currents(h: number) {
    const { ctx, pointer: p, top } = this;
    const R = 140;
    const active = p.force > 0.02;
    const put = (x: number, y: number, start: boolean) => {
      if (active) {
        const dx = x - p.x;
        const dy = y - p.y;
        if (dx < R && dx > -R && dy < R && dy > -R) {
          const d = Math.hypot(dx, dy);
          if (d < R && d > 0.1) {
            const k = ((1 - (d / R) ** 2) ** 2 * 32 * p.force) / (d + 26);
            x += dx * k;
            y += dy * k;
          }
        }
      }
      if (start) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    };
    const lo = top - 20;
    const hi = top + h + 20;
    const list = this.near(lo, hi);
    ctx.lineWidth = 1;
    for (let q = 1; q <= SHADES; q++) {
      ctx.beginPath();
      for (const { s, from, to } of list) {
        let pen = false;
        for (let i = from; i < to; i++) {
          if (s.a[i] === q && s.y[i] > lo && s.y[i] < hi) {
            if (!pen && i) put(s.x[i - 1], s.y[i - 1], true);
            else if (!pen) put(s.x[i], s.y[i], true);
            put(s.x[i], s.y[i], false);
            pen = true;
          } else pen = false;
        }
      }
      ctx.strokeStyle = `rgba(${CHALK},${shade(q)})`;
      ctx.stroke();
    }
    if (this.reduce) return;
    // Streaks: the same lines, a stretch at a time, carried downstream.
    const GAP = 74;
    const t = this.clock * 9.5;
    // Below a closed gate the water stands still, and when it opens the lines begin to run one after another.
    const { locks } = this.world;
    const [first, last] = [locks[0]?.y ?? Infinity, (locks.at(-1)?.y ?? 0) + 200];
    const still = (y: number, phase: number) => {
      if (y < first || y > last || this.runs.every((r) => r === 1)) return false;
      const k = locks.findLastIndex((l) => l.y <= y);
      return this.runs[k] <= phase - Math.max(0, (y - last + 140) / 140);
    };
    for (let part = 0; part < 3; part++) {
      ctx.beginPath();
      for (const { s, from, to } of list) {
        const off = (t + s.phase * GAP * 3) % GAP;
        for (let head = off + GAP * Math.max(0, Math.floor((from - off) / GAP)); head < to + 24; head += GAP) {
          const tail = head - 24 + part * 8;
          let pen = false;
          for (let k = 0; k <= 8; k++) {
            const f = tail + k;
            const i = Math.floor(f);
            if (i < 0 || i + 1 >= s.n || s.a[i] < 3 || s.y[i] < lo || s.y[i] > hi || still(s.y[i], s.phase)) {
              pen = false;
              continue;
            }
            const u = f - i;
            put(s.x[i] + (s.x[i + 1] - s.x[i]) * u, s.y[i] + (s.y[i + 1] - s.y[i]) * u, !pen);
            pen = true;
          }
        }
      }
      ctx.strokeStyle = `rgba(${CHALK},${0.1 + part * 0.13})`;
      ctx.stroke();
    }
  }

  private stretch(r: Route, a: number, b: number) {
    const { ctx } = this;
    a = Math.max(0, a);
    b = Math.min(r.total, b);
    if (b <= a) return;
    const p = pointAt(r, a);
    ctx.moveTo(p[0], p[1]);
    const end = indexAt(r, b);
    for (let i = indexAt(r, a) + 1; i <= end; i++) ctx.lineTo(r.pts[i][0], r.pts[i][1]);
    const q = pointAt(r, b);
    ctx.lineTo(q[0], q[1]);
  }
  private ink(r: Route, a: number, b: number, alpha: number, width: number) {
    const { ctx, world } = this;
    ctx.beginPath();
    this.stretch(r, a, b);
    ctx.strokeStyle = `rgba(${PAPER},${alpha})`;
    ctx.lineWidth = width;
    ctx.stroke();
    // Where the page's line crosses land it is drawn in ink.
    if (r === world.main && world.main.dry.length) {
      ctx.beginPath();
      for (const [from, to] of world.main.dry) this.stretch(r, Math.max(a, from), Math.min(b, to));
      ctx.strokeStyle = `rgba(${INK},${alpha})`;
      ctx.stroke();
    }
  }
  /** The request itself: a short bright streak with a green head. A call it makes on the side has no head. */
  private streak(r: Route, s: number, alpha = 1, length = 96, head = true) {
    for (let k = 0; k < 6; k++)
      this.ink(
        r,
        s - length + (k * length) / 6,
        s - length + ((k + 1) * length) / 6 + 0.5,
        alpha * (0.18 + k * 0.16),
        (head ? 1.8 : 1.4) + k * (head ? 0.4 : 0.16),
      );
    if (head) this.head(pointAt(r, s), alpha);
  }
  private head([x, y]: Pt, alpha = 1) {
    const { ctx } = this;
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(x, y, 8.5, 0, 7);
    ctx.fillStyle = "#0d0f11";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, 5.5, 0, 7);
    ctx.fillStyle = OK;
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  /** The springs' water: thin, always running, and one of them lit as far as the river. */
  private brooks(h: number) {
    const { clock, lit, top } = this;
    this.world.brooks.forEach((r, i) => {
      const [y0, y1] = [r.pts[0][1], r.pts[r.pts.length - 1][1]];
      if (y1 < top - 60 || y0 > top + h + 60) return;
      this.ink(r, 0, r.total, 0.42, 1.25);
      if (!this.reduce) for (let s = (clock * 46 + i * 37) % 88; s < r.total + 16; s += 88) this.ink(r, s - 16, s, 0.55, 1.5);
      if (i !== lit.i) return;
      const k = this.reduce ? 1 : Math.min(1, (clock - lit.since) / 0.65);
      const s = r.total * (1 - (1 - k) ** 3);
      this.ink(r, 0, s, 1, 2.5);
      const after = (clock - lit.since - 0.4) / 0.8;
      if (!this.reduce && after > 0 && after < 1) this.ripple(r.pts[r.pts.length - 1], after);
    });
  }

  private pageLine() {
    const { sMain: s, drawn } = this;
    const m = this.world.main;
    if (this.reduce) return this.ink(m, 0, this.targetMain(), 0.9, 1.75);
    if (drawn > s) this.ink(m, s, drawn, 0.5, 1.5);
    if (s < 1) return;
    this.ink(m, 0, s, 0.9, 1.75);
    this.streak(m, s, 1, Math.min(96, s));
  }

  private request() {
    const h = this.world.hero;
    const lit = this.arrived;
    for (const r of [h.trunk, h.left, h.right, h.after]) this.ink(r, 0, r.total, lit ? 0.8 : 0.3, lit ? 1.5 : 1.25);
    for (const { run, since } of this.gone) this.travel(run, 1 - (this.clock - since) / 0.25);
    if (this.run) this.travel(this.run, 1);
  }
  private travel({ touch, approach, A, t }: Run, alpha: number) {
    const h = this.world.hero;
    if (alpha <= 0) return;
    if (t < 0.8) this.ripple(touch, t / 0.8);
    if (t < A) {
      const s = approach.total * (1 - (1 - t / A) ** 1.5);
      return this.streak(approach, s, alpha, Math.min(96, s));
    }
    if (approach === h.trunk) this.ink(approach, 0, approach.total, 0.8 * alpha, 1.5);
    const k = Math.min(1, (t - A) / ROUND);
    for (const r of [h.left, h.right]) {
      const s = r.total * k;
      this.ink(r, 0, s, 0.8 * alpha, 1.5);
      if (k < 1) this.streak(r, s, alpha, Math.min(96, s), r === h.right);
    }
    const w = t - A - ROUND - WAIT;
    if (w <= 0) return;
    const worker = h.after.total * this.marks.worker;
    const s = w < OUT ? worker * (1 - (1 - w / OUT) ** 2) : worker + (h.after.total - worker) * Math.min(1, (w - OUT) / CALL);
    this.ink(h.after, 0, s, 0.8 * alpha, 1.5);
    if (s < h.after.total) this.streak(h.after, s, alpha, Math.min(96, s));
  }
  private ripple([x, y]: Pt, k: number) {
    const { ctx } = this;
    for (let i = 0; i < 3; i++) {
      const r = (k - i * 0.16) * 62;
      if (r <= 0) continue;
      ctx.beginPath();
      ctx.ellipse(x, y, r, r * 0.82, 0, 0, 7);
      ctx.strokeStyle = `rgba(${PAPER},${0.7 * (1 - k) * (1 - i * 0.25)})`;
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }
  }
}
