import { useEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";
import type { Chart } from "./chart";
import type { Pt } from "./geo";

/** How far from the pointer the lines still catch light, in px. */
const R = 150;
const PIECE = 20;

interface Piece {
  pts: Pt[];
  l: number;
  t: number;
  r: number;
  b: number;
}
/** The shore lines, cut into short pieces, so that only those at the pointer are drawn. */
function pieces(chart: Chart): Piece[] {
  return chart.echoes.flat().flatMap((loop) =>
    Array.from({ length: Math.ceil(loop.length / PIECE) }, (_, i) => {
      const pts = Array.from({ length: PIECE + 2 }, (_, k) => loop[(i * PIECE + k) % loop.length]);
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      return { pts, l: Math.min(...xs), t: Math.min(...ys), r: Math.max(...xs), b: Math.max(...ys) };
    }),
  );
}

/** The lines of the chart brighten round the pointer. A small canvas goes with it, and it is drawn only when the pointer moves. */
export function Light({ chart }: { chart: Chart }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const reduce = useReducedMotion() ?? false;
  useEffect(() => {
    if (reduce || !matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    const c = canvas.current!;
    const page = c.closest<HTMLElement>("[data-water]") ?? c.parentElement!;
    const ctx = c.getContext("2d")!;
    const dpr = Math.min(2, devicePixelRatio || 1);
    c.width = c.height = R * 2 * dpr;
    let shore: Piece[] | undefined;
    let raf = 0;
    let at: Pt = [0, 0];
    const draw = () => {
      raf = 0;
      shore ??= pieces(chart);
      const o = page.getBoundingClientRect();
      const [x, y] = [at[0] - o.left, at[1] - o.top];
      const [l, t] = [x - R, y - R];
      c.style.transform = `translate(${l}px, ${t}px)`;
      ctx.setTransform(dpr, 0, 0, dpr, -l * dpr, -t * dpr);
      ctx.clearRect(l, t, R * 2, R * 2);
      ctx.strokeStyle = "rgb(239 236 228)";
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (const s of shore) {
        if (s.r < l || s.l > l + R * 2 || s.b < t || s.t > t + R * 2) continue;
        s.pts.forEach((p, i) => {
          const q = s.pts[i + 1];
          if (!q) return;
          const [mx, my] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
          if (i) ctx.quadraticCurveTo(p[0], p[1], mx, my);
          else ctx.moveTo(mx, my);
        });
      }
      ctx.stroke();
      ctx.globalAlpha = 0.34;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const s of chart.streams) {
        if (s.bottom < t || s.top > t + R * 2) continue;
        let pen = false;
        for (let i = 1; i < s.n; i++) {
          const near = s.a[i] > 1 && Math.abs(s.x[i] - x) < R && Math.abs(s.y[i] - y) < R;
          if (near && !pen) ctx.moveTo(s.x[i - 1], s.y[i - 1]);
          if (near) ctx.lineTo(s.x[i], s.y[i]);
          pen = near;
        }
      }
      ctx.stroke();
      // Full at the pointer, and gone before the edge of the canvas.
      const fade = ctx.createRadialGradient(x, y, 0, x, y, R);
      fade.addColorStop(0, "#000");
      fade.addColorStop(0.35, "rgb(0 0 0 / 0.75)");
      fade.addColorStop(1, "transparent");
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = fade;
      ctx.fillRect(l, t, R * 2, R * 2);
      ctx.globalCompositeOperation = "source-over";
    };
    const ask = () => {
      if (c.style.opacity === "1") raf ||= requestAnimationFrame(draw);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      at = [e.clientX, e.clientY];
      c.style.opacity = "1";
      ask();
    };
    const leave = () => (c.style.opacity = "0");
    page.addEventListener("pointermove", move, { passive: true });
    page.addEventListener("pointerleave", leave);
    addEventListener("scroll", ask, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      page.removeEventListener("pointermove", move);
      page.removeEventListener("pointerleave", leave);
      removeEventListener("scroll", ask);
    };
  }, [chart, reduce]);
  return <canvas ref={canvas} className="absolute top-0 left-0 opacity-0 transition-opacity duration-300" style={{ width: R * 2, height: R * 2 }} />;
}
