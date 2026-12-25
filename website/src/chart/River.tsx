import { useEffect, useEffectEvent, useImperativeHandle, useMemo, useRef, type Ref } from "react";
import { useReducedMotion } from "motion/react";
import { Drawing } from "./Drawing";
import { Engine, type Events } from "./engine";
import { line, type Pt } from "./geo";
import type { World } from "./landing";

export interface RiverHandle {
  release: (from?: Pt) => void;
  drift: (from: Pt) => void;
}

/** The chart under the landing page, and the moving water on a canvas above it. */
export function River({ world, events, ref }: { world: World; events: Events; ref?: Ref<RiverHandle> }) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<Engine>(null);
  const arrived = useRef(false);
  const reduce = useReducedMotion() ?? false;
  const tell = useEffectEvent(<K extends keyof Events>(name: K, ...args: Parameters<NonNullable<Events[K]>>) => {
    if (name === "start") arrived.current = false;
    if (name === "done") arrived.current = true;
    (events[name] as ((...a: typeof args) => void) | undefined)?.(...args);
  });

  useEffect(() => {
    const e = new Engine(
      canvas.current!,
      host.current!.parentElement!,
      world,
      {
        start: () => tell("start"),
        pass: (id) => tell("pass", id),
        wait: (w) => tell("wait", w),
        time: (ms) => tell("time", ms),
        done: () => tell("done"),
        main: (s) => tell("main", s),
      },
      reduce,
      arrived.current,
    );
    engine.current = e;
    return () => e.destroy();
  }, [world, reduce]);
  useImperativeHandle(ref, () => ({ release: (from) => engine.current?.release(from), drift: (from) => engine.current?.drift(from) }), []);

  const drawing = useMemo(
    () => (
      <Drawing chart={world} rim="var(--color-line-strong)">
        <path d={line(world.main.pts)} fill="none" stroke="var(--color-paper)" strokeOpacity={0.36} strokeWidth={1.25} />
      </Drawing>
    ),
    [world],
  );
  return (
    <div ref={host} className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      {drawing}
      <canvas ref={canvas} className="absolute top-0 left-0" />
    </div>
  );
}
