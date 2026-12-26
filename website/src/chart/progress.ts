/** How far the request has come on the page's line, in px along it. It changes on every frame, so only what needs it listens, without drawing the page again. */
export interface Progress {
  set: (s: number) => void;
  listen: (heard: (s: number) => void) => () => void;
}
export function makeProgress(): Progress {
  let now = 0;
  const all = new Set<(s: number) => void>();
  return {
    set: (s) => {
      now = s;
      all.forEach((heard) => heard(s));
    },
    listen: (heard) => {
      all.add(heard);
      heard(now);
      return () => void all.delete(heard);
    },
  };
}

/** One frame's step of the request to where the reader is. However far that is, it takes about a second. */
export const chase = (now: number, target: number, dt: number) => (Math.abs(target - now) < 0.6 ? target : now + (target - now) * (1 - Math.exp(-dt * 9)));

/** [document y, length along the line], from the top of the page to its end. */
export type Anchor = [number, number];

/** Where the line should have come to for a reader who is here: a little below the middle of the window, and at its end with the end of the page. */
export function reach(anchors: Anchor[], total: number, vh: number) {
  const max = document.documentElement.scrollHeight - innerHeight;
  const y = scrollY + vh * (0.62 + 0.3 * (max > 0 ? Math.max(0, scrollY / max - 0.8) / 0.2 : 0));
  if (y <= anchors[0][0]) return anchors[0][1];
  for (let i = 1; i < anchors.length; i++) {
    const [y0, s0] = anchors[i - 1];
    const [y1, s1] = anchors[i];
    if (y < y1) return s0 + ((y - y0) / (y1 - y0)) * (s1 - s0);
  }
  return total;
}
