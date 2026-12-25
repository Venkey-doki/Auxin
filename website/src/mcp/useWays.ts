import { useLayoutEffect, useState, type RefObject } from "react";
import { route, spline, type Pt, type Route } from "@/chart/geo";

/**
 * A route for each question: through the elements of `root` that are marked `data-at`, wherever the page has set them.
 * Marks can stand for a gauge or only for a bend of the way.
 */
export function useWays(root: RefObject<HTMLElement | null>, ways: string[][]) {
  const [routes, setRoutes] = useState<{ route: Route; at: Record<string, number> }[]>();
  useLayoutEffect(() => {
    const el = root.current!;
    const measure = () => {
      const o = el.getBoundingClientRect();
      const place = (id: string): Pt[] =>
        [...el.querySelectorAll(`[data-at="${id}"]`)]
          .filter((n) => n.getClientRects().length > 0)
          .map((n) => {
            const r = n.getBoundingClientRect();
            return [r.left + r.width / 2 - o.left, r.top + r.height / 2 - o.top];
          });
      setRoutes(
        ways.map((way) => {
          const stops = way.flatMap((id) => place(id).map((p) => ({ id, p })));
          const line = route(
            spline(
              stops.map((s) => s.p),
              false,
            ),
          );
          // In order: a way may pass the same point of the page twice.
          const at: Record<string, number> = {};
          let from = 0;
          for (const { id, p } of stops) {
            let i = from;
            while (i < line.pts.length - 1 && Math.hypot(line.pts[i][0] - p[0], line.pts[i][1] - p[1]) > 0.01) i++;
            at[id] = line.len[i];
            from = i;
          }
          return { route: line, at };
        }),
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    void document.fonts.ready.then(measure);
    return () => ro.disconnect();
  }, [root, ways]);
  return routes;
}
