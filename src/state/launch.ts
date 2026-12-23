import type { Group } from "../lib/types";

/** What starting in order needs to know about services; the store supplies the real thing. */
export interface LaunchDeps {
  /** Starts the service; false when it couldn't. */
  start(id: string): Promise<boolean>;
  waitReady(id: string): Promise<{ ok: true } | { ok: false; why: string }>;
  cancelled(): boolean;
}

export type LaunchResult =
  | { status: "ready" }
  | { status: "cancelled" }
  /** `notStarted` leaves out `serviceId`; services that did start keep running. */
  | { status: "failed"; serviceId: string; why: string; notStarted: string[] };

/** The group's start order, brought in line with the services it has now. */
export function normalizeStages(g: Group): string[][] {
  const left = new Set(g.serviceIds);
  // `delete` is true once per service in the group: that drops removed ones and repeats.
  const stages = (g.stages ?? []).map((ids) => ids.filter((id) => left.delete(id))).filter((ids) => ids.length);
  const last = [...(stages.pop() ?? []), ...left];
  return last.length ? [...stages, last] : [];
}

/** Starts each stage once every service of the one before is ready. */
export async function launchStages(stages: string[][], d: LaunchDeps): Promise<LaunchResult> {
  for (const [i, stage] of stages.entries()) {
    if (d.cancelled()) return { status: "cancelled" };
    const starts = stage.map((id) => d.start(id));
    const problem = await firstProblem(
      stage.map(async (id, n) => {
        if (!(await starts[n])) return { id, why: "It couldn't start" };
        const r = await d.waitReady(id);
        return r.ok ? null : { id, why: r.why };
      }),
    );
    if (d.cancelled()) return { status: "cancelled" };
    if (problem) {
      const started = await Promise.all(starts);
      const missed = stage.filter((id, n) => !started[n] && id !== problem.id);
      return { status: "failed", serviceId: problem.id, why: problem.why, notStarted: [...missed, ...stages.slice(i + 1).flat()] };
    }
  }
  return { status: "ready" };
}

/** The first problem, as soon as there is one; null once every check came out clean. */
function firstProblem<T>(checks: Promise<T | null>[]): Promise<T | null> {
  return new Promise((resolve, reject) => {
    for (const c of checks) c.then((p) => p && resolve(p), reject);
    void Promise.all(checks).then(() => resolve(null), reject);
  });
}
