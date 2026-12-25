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
export function River({
  world,
  events,
  lit,
  gates,
  ref,
}: {
  world: World;
  events: Events;
  /** The spring that is lit. */
  lit: number;
  /** How many lock gates stand open. */
  gates: number;
  ref?: Ref<RiverHandle>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<Engine>(null);
  const reduce = useReducedMotion() ?? false;
  const standing = useEffectEvent(() => gates);

  useEffect(() => {
    const before = engine.current;
    const e = new Engine(canvas.current!, host.current!.parentElement!, world, events, reduce, before?.arrived, standing());
    engine.current = e;
    // The land was drawn anew under a travelling request: it sets out again.
    if (before?.underway) e.release();
    return () => e.destroy();
  }, [world, events, reduce]);
  useEffect(() => engine.current!.gates(gates), [gates]);
  useEffect(() => engine.current!.light(lit), [world, reduce, lit]);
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
