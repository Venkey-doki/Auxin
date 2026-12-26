/** What a page tells the parts that stand in its water. */
import { createContext, useContext, useEffect, useState, type RefObject } from "react";
import { NO_STOPS, type Stops } from "./measure";
import { makeProgress, type Progress } from "./progress";

export interface Water {
  /** How far the request has come along the page's line. */
  progress: Progress;
  /** How far along it each `data-way` stands. */
  stops: Stops;
}
export const WaterContext = createContext<Water>({ progress: makeProgress(), stops: NO_STOPS });

/** Whether the request has reached this `data-way` element. */
export function usePassed(ref: RefObject<Element | null>) {
  const { progress, stops } = useContext(WaterContext);
  const [passed, setPassed] = useState(false);
  useEffect(() => {
    const at = ref.current ? stops.get(ref.current) : undefined;
    if (at === undefined) return;
    return progress.listen((s) => setPassed(s >= at - 2));
  }, [progress, stops, ref]);
  return passed;
}
