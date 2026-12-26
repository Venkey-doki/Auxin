/** The inner pages: still water round their lands, and if they have gauges, a line through them. */
import { buildBanks, isWide } from "./banks";
import { drawChart, type Chart } from "./chart";
import { buildField, nearest, noise, spline, survey, type Land, type Pt } from "./geo";
import type { PageBoxes } from "./measure";
import type { Anchor } from "./progress";
import { byWater, layLine } from "./way";

export type Line = ReturnType<typeof layLine>;
interface PageWorld extends Chart {
  main?: Line;
  anchors: Anchor[];
  stops: number[];
}

/** The site's header stands on the water above this. */
const HEADER = 78;

export function pageWorld({ W, H, lands, straits, ways, keep, foot }: PageBoxes, coarse = false): PageWorld {
  const tight = !isWide();
  const banks = buildBanks({ W, H, top: HEADER, lands, straits, foot });
  // A tall page is drawn a little coarser: nobody sees it, and it stays quick.
  const field = buildField(W, H, banks.lands, banks.edge, (tight ? 7 : 10) * (coarse ? 2 : H > 7000 ? 1.4 : 1), banks.calm);
  const main = ways.length > 1 ? layLine(field, byWater(field, ways, keep, tight)) : undefined;
  const stops = ways.map((p) => (main ? nearest(main, p) : 0));
  const anchors: Anchor[] = [];
  if (main) {
    ways.forEach(([, y], i) => {
      const last = anchors[anchors.length - 1];
      if (!last || (y > last[0] + 1 && stops[i] > last[1])) anchors.push([y, stops[i]]);
    });
    anchors[anchors.length - 1] = [Math.min(anchors[anchors.length - 1][0], H - 90), main.total];
  }
  return { ...drawChart({ W, H, lands: banks.lands, field, calm: banks.calm, inflows: banks.inflows, keep, tight }), main, anchors, stops };
}

/** The docs: land to read on, still water in the margin. `shore` is 0 on a narrow page, where the water is the strip behind the header. */
export function docsWorld(W: number, H: number, shore: number, menuRight: number): PageWorld {
  return { ...docsChart(W, H, shore, menuRight), anchors: [], stops: [] };
}
function docsChart(W: number, H: number, shore: number, menuRight: number): Chart {
  const wide = shore > 0;
  const bays = Math.max(3, Math.round((H - 260) / 190));
  const land: Pt[] = wide
    ? [
        [shore - 34, -90],
        [shore - 20, 40],
        [shore + 12, 120],
        ...Array.from({ length: bays }, (_, i): Pt => [shore + 15 * noise(i * 1.7, 4), 230 + (i * (H - 320)) / bays]),
        [shore + 6, H - 60],
        [shore - 14, H + 90],
        [W + 90, H + 90],
        [W + 90, -90],
      ]
    : [
        [-90, HEADER + 4],
        [W * 0.22, HEADER - 4],
        [W * 0.5, HEADER + 6],
        [W * 0.76, HEADER - 4],
        [W + 90, HEADER + 5],
        [W + 90, H + 90],
        [-90, H + 90],
      ];
  const lands: Land[] = [{ coast: survey(spline(land, true), wide ? 6 : 3, 2), psi: 1 }];
  // Beyond the shore there is nothing but land: the current is worked out for the water alone.
  const w = wide ? Math.min(W, shore + 120) : W;
  const h = wide ? H : Math.min(H, HEADER + 90);
  const field = buildField(w, h, lands, wide ? (x) => Math.max(0, Math.min(1, x / shore)) : (_, y) => Math.max(0, Math.min(1, y / HEADER)), wide ? 10 : 7);
  const chart = drawChart({
    W: w,
    H: h,
    lands,
    field,
    inflows: wide
      ? [
          [
            [0, -20, 0],
            [shore, -20, 1],
          ],
        ]
      : [],
    keep: [wide ? { l: -40, t: -40, r: menuRight, b: H + 40 } : { l: -40, t: -40, r: W + 40, b: H }],
    tight: !wide,
  });
  return { ...chart, W, H };
}
