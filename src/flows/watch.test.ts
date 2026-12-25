import { describe, expect, it, vi } from "vitest";
import type { Span } from "../lib/api";
import { buildJourney } from "./journey";
import { hasUnreadMessages, ownSpans, WATCH, watchTrace, type WatchOptions } from "./watch";

const T1 = "a".repeat(32);
const T2 = "b".repeat(32);
const span = (p: Partial<Span> & { spanId: string }): Span => ({
  traceId: T1,
  parentSpanId: null,
  name: p.spanId,
  kind: "server",
  service: "api",
  startMs: 0,
  durationMs: 10,
  status: "unset",
  statusMessage: null,
  attributes: [],
  links: [],
  ...p,
});
const server = span({ spanId: "server" });
const sent = span({ spanId: "sent", parentSpanId: "server", kind: "producer", startMs: 2 });
const read = span({ spanId: "read", traceId: T2, kind: "consumer", service: "worker", startMs: 5, links: [{ traceId: T1, spanId: "sent" }] });

/** Runs a watch on a clock that only its own sleeps move. `spansAt` is what the receiver holds at a time. */
async function watch(
  spansAt: (t: number) => Span[],
  opts: Partial<Omit<WatchOptions, "responded" | "cancelled">> & { respondsAt?: number; cancelAt?: number } = {},
) {
  const { respondsAt = 0, cancelAt = Infinity, ...rest } = opts;
  let t = 0;
  const seen: { at: number; ids: string[]; spans: Span[] }[] = [];
  const state = await watchTrace({
    fetch: async () => spansAt(t),
    onSpans: (spans) => seen.push({ at: t, ids: spans.map((s) => s.spanId), spans }),
    pending: hasUnreadMessages,
    responded: () => t >= respondsAt,
    cancelled: () => t >= cancelAt,
    sleep: async (ms) => void (t += ms),
    now: () => t,
    ...rest,
  });
  return { state, endedAt: t, seen };
}

describe("watchTrace", () => {
  it("late_spans_are_added, and the quiet time starts again with them", async () => {
    const r = await watch((t) => (t < 5000 ? [server] : [server, span({ spanId: "late", startMs: 4000 })]));
    expect(r.state).toBe("done");
    expect(r.seen.map((s) => [s.at, s.ids])).toEqual([
      [0, ["server"]],
      [5000, ["server", "late"]],
    ]);
    expect(r.endedAt).toBe(5000 + WATCH.quietMs);
  });

  it("ends_waiting_after_120s_when_a_message_is_unread", async () => {
    const r = await watch(() => [server, sent], { respondsAt: 1000 });
    expect(r.state).toBe("waiting");
    // Counted from the response, not from the send.
    expect(r.endedAt).toBe(1000 + WATCH.maxMs);
  });

  it("goes quiet normally once the message is picked up", async () => {
    const r = await watch((t) => (t < 60_000 ? [server, sent] : [server, sent, read]));
    expect(r.state).toBe("done");
    expect(r.endedAt).toBe(60_000 + WATCH.quietMs);
  });

  it("an open span keeps the journey live until it ends", async () => {
    const job = span({ spanId: "job", inProgress: true, durationMs: 0 });
    const r = await watch((t) => [server, t < 60_000 ? job : { ...job, inProgress: undefined, durationMs: 60_000 }]);
    expect([r.state, r.endedAt]).toEqual(["done", 60_000 + WATCH.quietMs]);
    expect(await watch(() => [server, job])).toMatchObject({ state: "waiting", endedAt: WATCH.maxMs });
  });

  it("works out what is still pending once per change, however long it waits", async () => {
    const pending = vi.fn(hasUnreadMessages);
    const r = await watch((t) => (t < 60_000 ? [server, sent] : [server, sent, read]), { pending });
    expect(r.state).toBe("done");
    expect(pending).toHaveBeenCalledTimes(2);
  });

  it("doesn't follow work that never stops for longer than the limit", async () => {
    const r = await watch((t) => [server, span({ spanId: `tick${Math.floor(t / 1000)}` })]);
    expect([r.state, r.endedAt]).toEqual(["waiting", WATCH.maxMs]);
  });

  it("is_not_done_before_the_response, and waits for the spans sent with it", async () => {
    const r = await watch(() => [server], { respondsAt: 30_000 });
    expect([r.state, r.endedAt]).toEqual(["done", 30_000 + WATCH.quietMs]);
  });

  it("one_failed_read_does_not_end_it", async () => {
    // The read that would have ended it fails; the next one has something new.
    const r = await watch((t) => {
      if (t === WATCH.quietMs) throw new Error("receiver busy");
      return t > WATCH.quietMs ? [server] : [];
    });
    const lateAt = WATCH.quietMs + WATCH.everyMs;
    expect(r.seen.map((s) => [s.at, s.ids])).toEqual([[lateAt, ["server"]]]);
    expect([r.state, r.endedAt]).toEqual(["done", lateAt + WATCH.quietMs]);
  });

  it("cancel_ends_stopped, also when it comes while a read is under way", async () => {
    expect(await watch(() => [server], { cancelAt: 500 })).toMatchObject({ state: "stopped", endedAt: 500 });

    let cancelled = false;
    const onSpans = vi.fn();
    const state = await watchTrace({
      fetch: async () => {
        cancelled = true;
        return [server];
      },
      onSpans,
      pending: () => false,
      responded: () => true,
      cancelled: () => cancelled,
      sleep: async () => undefined,
      now: () => 0,
    });
    expect(state).toBe("stopped");
    expect(onSpans).not.toHaveBeenCalled();
  });
});

describe("what counts as a change", () => {
  it("an unchanged trace is reported once, whatever order the receiver lists it in", async () => {
    const [a, b] = [span({ spanId: "a" }), span({ spanId: "b", traceId: T2 })];
    // Fresh objects every time, as each read parses new ones; and one export delivered twice.
    const r = await watch((t) => structuredClone((t / WATCH.everyMs) % 2 ? [b, a] : [a, b, a]));
    expect(r.seen).toHaveLength(1);
    expect(r.seen[0].ids).toEqual(["a", "b"]);
    expect(r.endedAt).toBe(WATCH.quietMs);
  });

  it("a span replaced by its finished version is reported, even when it took no time", async () => {
    // As sent by the start helper: the same span first open, then finished.
    const open = { ...span({ spanId: "job", durationMs: 0 }), inProgress: true } as Span;
    const finished = span({ spanId: "job", durationMs: 0 });
    const r = await watch((t) => [server, t < 1000 ? open : finished]);
    expect(r.seen.map((s) => s.at)).toEqual([0, 1000]);
    expect(r.seen[1].spans.find((s) => s.spanId === "job")).toBe(finished);
  });

  it("a span that turns into an error, or gains attributes, is reported", async () => {
    const versions = [server, { ...server, status: "error" as const }, { ...server, status: "error" as const, attributes: [["k", "v"]] as [string, string][] }];
    const r = await watch((t) => [versions[Math.min(2, Math.floor(t / 1000))]]);
    expect(r.seen.map((s) => s.at)).toEqual([0, 1000, 2000]);
  });

  it("two versions of a span in one read settle on the last, instead of taking turns", async () => {
    const r = await watch(() => [server, { ...server, durationMs: 20 }]);
    expect(r.seen.map((s) => s.spans.map((x) => x.durationMs))).toEqual([[20]]);
    expect(r.state).toBe("done");
  });

  it("keeps spans the receiver has dropped to make room", async () => {
    const r = await watch((t) => (t < 1000 ? [server, sent] : t < 2000 ? [] : [read]));
    expect(r.seen.map((s) => s.ids)).toEqual([
      ["server", "sent"],
      ["server", "sent", "read"],
    ]);
    expect(r.state).toBe("done");
  });
});

describe("hasUnreadMessages", () => {
  it("is about sent messages without a reader, joined by a parent or by a link", () => {
    expect(hasUnreadMessages([])).toBe(false);
    expect(hasUnreadMessages([server])).toBe(false);
    expect(hasUnreadMessages([server, sent])).toBe(true);
    expect(hasUnreadMessages([server, sent, read])).toBe(false);
    expect(hasUnreadMessages([server, { ...sent, readElsewhere: true }])).toBe(false);
    expect(hasUnreadMessages([server, sent, span({ spanId: "child", parentSpanId: "sent", kind: "consumer" })])).toBe(false);
  });

  it("isn't satisfied by the sender's own child spans, another message's reader, or the same id in another trace", () => {
    expect(hasUnreadMessages([sent, span({ spanId: "http", parentSpanId: "sent", kind: "client" })])).toBe(true);
    expect(hasUnreadMessages([sent, span({ spanId: "sent2", kind: "producer" }), read])).toBe(true);
    expect(hasUnreadMessages([sent, span({ spanId: "x", traceId: T2, parentSpanId: "sent", kind: "consumer" })])).toBe(true);
  });

  it("doesn't wait for a message whose sending failed", () => {
    expect(hasUnreadMessages([server, { ...sent, status: "error" }])).toBe(false);
  });

  it("waits for whatever is still open, also when it is only part of a step", () => {
    const open = { inProgress: true, durationMs: 0 };
    expect(hasUnreadMessages([{ ...server, ...open }])).toBe(true);
    // The answer has arrived, the end of the call hasn't.
    const call = span({ spanId: "call", kind: "client", attributes: [["rpc.method", "Get"]], ...open });
    expect(hasUnreadMessages([call, span({ spanId: "answer", parentSpanId: "call", service: "billing" })])).toBe(true);
  });

  it("counts the messages that the journey shows as unread, and no others", () => {
    const python: Partial<Span> = {
      kind: "client",
      attributes: [
        ["rpc.system", "aws-api"],
        ["rpc.service", "SQS"],
        ["rpc.method", "SendMessage"],
      ],
    };
    const part = (p: Partial<Span>) => span({ spanId: "part", parentSpanId: "sent", kind: "internal", startMs: 4, ...p });
    const celery = { ...sent, attributes: [["celery.action", "apply_async"]] as [string, string][] };
    const rabbit = { ...sent, attributes: [["messaging.system", "rabbitmq"]] as [string, string][] };
    const cases: [string, Span[], boolean][] = [
      ["Python sends SQS messages in client spans", [{ ...sent, ...python }], true],
      ["and one of those is read like any other", [{ ...sent, ...python }, read], false],
      ["a browser reads nothing from a queue", [{ ...sent, attributes: [["messaging.system", "socket.io"]] }], false],
      ["one message sent through two libraries", [celery, part(python), { ...read, links: [{ traceId: T1, spanId: "part" }] }], false],
      ["a worker without a consumer span", [sent, part({ service: "worker", startMs: 90 })], false],
      ["a worker in the same service", [sent, part({ startMs: 90 })], false],
      ["what the sender does when the message is confirmed", [rabbit, part({ startMs: 90 })], true],
      ["a service that answered a call the sender made then", [rabbit, part({ kind: "server", service: "audit", startMs: 90 })], true],
    ];
    for (const [name, spans, unread] of cases) {
      expect(hasUnreadMessages(spans), name).toBe(unread);
      expect(
        buildJourney(spans, [T1]).some((s) => s.text === "nobody seen picking it up yet"),
        name,
      ).toBe(unread);
    }
  });

  it("doesn't wait for another request whose message was read in the same go", () => {
    const worker = (p: Partial<Span> & { spanId: string }) => span({ traceId: T2, service: "worker", ...p });
    const theirs = worker({ spanId: "theirs", kind: "consumer", links: [{ traceId: "d".repeat(32), spanId: "gone" }] });
    const batch = [sent, read, theirs, worker({ spanId: "next", parentSpanId: "theirs", kind: "producer" })];
    expect(hasUnreadMessages(batch, [T1])).toBe(false);
    expect(hasUnreadMessages([...batch.slice(0, 2), { ...theirs, inProgress: true }], [T1])).toBe(false);
    expect(hasUnreadMessages([...batch, worker({ spanId: "ours", parentSpanId: "read", kind: "producer" })], [T1])).toBe(true);
  });
});

describe("ownSpans", () => {
  const ids = (spans: Span[]) => ownSpans(spans, T1).map((s) => s.spanId);
  const link = (traceId: string, spanId: string) => ({ links: [{ traceId, spanId }] });

  it("follows the request's messages through several queues, in whatever order the spans come", () => {
    const T3 = "c".repeat(32);
    const forwarded = span({ spanId: "forwarded", traceId: T2, kind: "producer" });
    const last = span({ spanId: "last", traceId: T3, kind: "consumer", ...link(T2, "forwarded") });
    expect(ids([last, forwarded, read, sent, server])).toEqual(["last", "forwarded", "read", "sent", "server"]);
  });

  it("leaves out the request whose message this one read, and work nobody linked to it", () => {
    const drain = span({ spanId: "drain", kind: "consumer", ...link(T2, "orders") });
    expect(ids([drain, span({ spanId: "orders", traceId: T2, kind: "producer" }), span({ spanId: "x", traceId: "d".repeat(32) })])).toEqual(["drain"]);
  });
});
