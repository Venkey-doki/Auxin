import { useCallback, useEffect, useRef, useState } from "react";

/** How long each service of the sample group takes to be ready, in ms. */
const TAKES = [1700, 2200, 1500];

/**
 * A sample group that starts in order: how many of its services are ready, and so how many gates of the river stand open.
 * Without movement it is running from the start, as the request's line is drawn whole.
 */
export function useGroup(reduce: boolean) {
  const list = useRef<HTMLOListElement>(null);
  const [ready, setReady] = useState(reduce ? TAKES.length : 0);
  const [starting, setStarting] = useState(false);
  const touched = useRef(false);
  /** When it began by itself. */
  const alone = useRef(-Infinity);

  useEffect(() => {
    if (!starting) return;
    const t = setTimeout(() => {
      setReady(ready + 1);
      if (ready + 1 === TAKES.length) setStarting(false);
    }, TAKES[ready]);
    return () => clearTimeout(t);
  }, [starting, ready]);

  const start = useCallback(() => {
    touched.current = true;
    setReady(0);
    setStarting(true);
  }, []);
  const stop = useCallback(() => {
    // A press that was meant for "Start all", just as the group began by itself.
    if (performance.now() - alone.current < 800) return;
    setReady(0);
    setStarting(false);
  }, []);

  // The request waits at the first gate for a reader to start the group. Once all the gates are in view it starts by itself, once,
  // and behind one who has left it the gates stand open, or the request could never go on.
  useEffect(() => {
    const look = () => {
      const first = list.current!.firstElementChild!.getBoundingClientRect();
      const last = list.current!.lastElementChild!.getBoundingClientRect();
      if (last.top < 0) {
        touched.current = true;
        setReady(TAKES.length);
        setStarting(false);
      } else if (first.top < innerHeight * 0.45 && last.top < innerHeight * 0.85 && !touched.current && !reduce) {
        alone.current = performance.now();
        start();
      }
    };
    look();
    addEventListener("scroll", look, { passive: true });
    return () => removeEventListener("scroll", look);
  }, [reduce, start]);

  return { list, ready, starting, start, stop };
}
export type Group = ReturnType<typeof useGroup>;
