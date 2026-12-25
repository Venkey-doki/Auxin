/**
 * Following a request's trace (docs/flows-spec.md §5.0): its spans are read again
 * and again until the work it started goes quiet. The reads and the clock are
 * passed in, so this is testable without a receiver.
 */
import type { Span } from "../lib/api";
import { buildJourney } from "./journey";

export type JourneyState = "live" | "done" | "waiting" | "stopped";

export interface WatchOptions {
  /** The spans there are now, or none when nothing is new. */
  fetch: () => Promise<Span[]>;
  /** Called with every span so far, by start time, only when something changed. */
  onSpans: (spans: Span[]) => void;
  pending: (spans: Span[]) => boolean;
  /** A trace is never "done" before its request is. */
  responded: () => boolean;
  cancelled: () => boolean;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/** Quiet is longer than the 5 s SDKs hold finished spans for by default. */
export const WATCH = { everyMs: 250, quietMs: 6000, maxMs: 120_000 };

/**
 * Ends `done` when nothing is pending and nothing new came for a while, `waiting`
 * when work was still going at the time limit, and `stopped` when cancelled.
 */
export async function watchTrace(o: WatchOptions): Promise<Exclude<JourneyState, "live">> {
  let spans: Span[] = [];
  let changedAt = o.now();
  let respondedAt: number | undefined;
  /** Of `spans` as they are now, once asked for. */
  let pending: boolean | undefined;
  for (;;) {
    if (o.cancelled()) return "stopped";
    const read = await o.fetch().catch(() => null);
    // Cancelled while reading: these spans are no longer wanted.
    if (o.cancelled()) return "stopped";
    const now = o.now();
    const merged = mergeSpans(spans, read ?? []);
    if (merged !== spans) {
      spans = merged;
      pending = undefined;
      changedAt = now;
      o.onSpans(spans);
    }
    if (o.responded()) {
      respondedAt ??= now;
      // A failed read can't say that nothing is new.
      if (read && now - Math.max(changedAt, respondedAt) >= WATCH.quietMs && !(pending ??= o.pending(spans))) return "done";
      if (now - respondedAt >= WATCH.maxMs) return "waiting";
    }
    await o.sleep(WATCH.everyMs);
  }
}

const spanKey = (traceId: string, spanId: string) => `${traceId}/${spanId}`;

/**
 * Every plain field of a span, and how long each of its lists is. A running span
 * and its finished version always differ in one of these, so attribute values
 * don't have to be compared on every read.
 */
const version = (s: Span) =>
  Object.values(s)
    .map((v) => (Array.isArray(v) ? v.length : v))
    .join("|");

/**
 * `spans` with what a read brought, by start time; the same list when no span is new or
 * replaced. The order of a read means nothing, and spans the receiver has dropped since are kept. So are those it has
 * found to be another request's: it can't be told which of the two happened.
 */
export function mergeSpans(spans: Span[], read: Span[]): Span[] {
  const known = new Map(spans.map((s) => [spanKey(s.traceId, s.spanId), s]));
  let changed = false;
  // By id first: when one read holds two versions of a span, the last one counts.
  for (const [id, s] of new Map(read.map((s) => [spanKey(s.traceId, s.spanId), s]))) {
    const before = known.get(id);
    if (before && version(before) === version(s)) continue;
    known.set(id, s);
    changed = true;
  }
  return changed ? [...known.values()].sort((a, b) => a.startMs - b.startMs) : spans;
}

/**
 * A request's own spans, and those of the work its messages led to. The receiver also returns
 * traces the request itself links back to, and what else those sent isn't this request's work.
 */
export function ownSpans(spans: Span[], traceId: string): Span[] {
  const own = new Set([traceId]);
  // Spans come in any order, so this repeats until a pass finds no further trace.
  for (let before = 0; before < own.size;) {
    before = own.size;
    for (const s of spans) if (s.links.some((l) => own.has(l.traceId))) own.add(s.traceId);
  }
  return spans.filter((s) => own.has(s.traceId));
}

/**
 * Whether more is sure to come: a message was sent that nobody has picked up, or a span is still open.
 * Goes by the journey, so the two always agree. With `ownTraceIds` it leaves out, as the journey does,
 * what a worker did for other requests whose messages it read in the same go.
 */
export function hasUnreadMessages(spans: Span[], ownTraceIds: string[] = []): boolean {
  return buildJourney(spans, ownTraceIds).some((step) => step.endMs === null || step.spans.some((s) => s.inProgress));
}
