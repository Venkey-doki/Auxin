/**
 * A request's way over its flow's map: the services it went through and the databases, caches
 * and queues they used, in the order it reached them. Pure, so it's testable without the map.
 */
import type { EdgeRun, NodeRun } from "../map/GraphCanvas";
import type { JourneyStep, JourneyTarget } from "./journey";
import type { Hop } from "./trace";

export interface Path {
  /** The nodes it reached, in order. */
  stops: ({ id: string } & NodeRun)[];
  /** The links it took. They point the way the map draws them: a queue's reader links to the queue. */
  links: { from: string; to: string; state: EdgeRun }[];
  /** Where it is: at the step that's running, else at the one that finished last. */
  at?: { id: string; running: boolean };
}

/** The map's nodes. Neither finds anything for what isn't on it. */
export interface Places {
  /** By the name a service has in its spans. */
  service: (name: string) => string | undefined;
  target: (t: JourneyTarget) => string | undefined;
}

/** What a node or link shows when several steps went there. */
const STRONGEST: EdgeRun[] = ["live", "bad", "ok"];
const stronger = (a: EdgeRun, b: EdgeRun) => STRONGEST.find((s) => s === a || s === b)!;

/** With `live` off, a step that never finished no longer counts as running: nothing is listening for its end. */
export function spanPath(steps: JourneyStep[], places: Places, live: boolean): Path {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const stops = new Map<string, { startMs: number; run: NodeRun }>();
  const links = new Map<string, Path["links"][number]>();
  const reach = (id: string | undefined, startMs: number, state: EdgeRun, ms?: number) => {
    if (!id) return;
    const { run, ...before } = stops.get(id) ?? { startMs, run: { state } };
    const longest = ms === undefined ? run.ms : Math.max(run.ms ?? 0, Math.round(ms));
    stops.set(id, { startMs: Math.min(before.startMs, startMs), run: { state: stronger(run.state, state), ms: longest } });
  };
  const link = (from: string | undefined, to: string | undefined, state: EdgeRun) => {
    if (!from || !to || from === to) return;
    const key = `${from}→${to}`;
    links.set(key, { from, to, state: stronger(links.get(key)?.state ?? state, state) });
  };
  let last: { step: JourneyStep; place: string } | undefined;

  for (const step of steps) {
    const { kind, startMs, endMs } = step;
    const service = places.service(step.service);
    const target = service && step.target && places.target(step.target);
    /** Where the step happens: at what the service used, or in the service itself. */
    const place = kind === "wait" ? target : kind === "picked-up" ? service : (target ?? service);
    if (place && (!last || isLater(step, last.step))) last = { step, place };
    const running = live && step.state === "running";
    const ms = endMs === null ? undefined : endMs - startMs;
    const result = running ? "live" : step.state === "error" ? "bad" : "ok";

    // A message was in its queue before the service had it. How the work on it went says nothing about the queue.
    if (kind === "picked-up") reach(target, startMs, "ok");
    for (const s of step.spans) {
      const own = s.service === step.service;
      // A failure shows where it happened. Whoever asked may have coped with it; if not, its own span says so.
      const failedHere = own && s.status === "error" && place === service;
      reach(places.service(s.service), Math.max(s.startMs, startMs), failedHere ? "bad" : "ok", own ? ms : s.durationMs);
    }
    if (kind !== "picked-up") reach(target, startMs, result, ms);
    if (running) reach(place, startMs, "live");

    if (kind === "wait") continue;
    link(service, target, kind === "picked-up" ? "ok" : result);
    // Whoever called it, or sent it the message; a queue on the map stands between those two.
    if (kind === "picked-up" && target) continue;
    const callers = [byId.get(step.parentId ?? "")?.service, ...step.spans.map((s) => s.service)];
    for (const name of new Set(callers)) if (name) link(places.service(name), service, result);
  }

  return {
    stops: [...stops].sort(([, a], [, b]) => a.startMs - b.startMs).map(([id, { run }]) => ({ id, ...(run.state === "live" ? { state: run.state } : run) })),
    links: [...links.values()],
    at: last && { id: last.place, running: live && last.step.state === "running" },
  };
}

/** Whether `a` ended after `b`, or is still going while `b` isn't. */
const isLater = (a: JourneyStep, b: JourneyStep) => (a.endMs ?? Infinity) > (b.endMs ?? Infinity) || (a.endMs === b.endMs && a.startMs > b.startMs);

/** Log lines only tell which services had the request, one after the other. */
export function hopPath(hops: Hop[]): Path {
  return {
    stops: hops.map(({ alias, ok, ms, approx }) => ({ id: alias, state: ok ? "ok" : "bad", ms, approx })),
    links: hops.slice(1).map((h, i) => ({ from: hops[i].alias, to: h.alias, state: h.ok ? "ok" : "bad" })),
  };
}
