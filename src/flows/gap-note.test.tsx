// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

const { receiver } = vi.hoisted(() => ({ receiver: { otelLastSeen: vi.fn(), otelRecent: vi.fn(), otelSpans: vi.fn() } }));
vi.mock("../lib/api", () => ({ api: { saveConfig: vi.fn(async () => undefined), ...receiver } }));
/** The computer the app runs on. */
const computer = vi.hoisted(() => ({ isWindows: false }));
vi.mock("../lib/util", async (original) => ({
  ...(await original<typeof import("../lib/util")>()),
  get isWindows() {
    return computer.isWindows;
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { Span, TraceSummary } from "../lib/api";
import type { DetectedService } from "../lib/types";
import { emptyTopology, type Discovery } from "../map/model";
import { useMap } from "../map/store";
import { useStore } from "../state/store";
import { buildJourney, type JourneyStep } from "./journey";
import { JourneyView } from "./JourneyView";
import { useFlows } from "./store";
import type { JourneyState } from "./watch";

const files = import.meta.glob<Span[]>("./fixtures/queues/*.json", { eager: true, import: "default" });
const recorded = (name: string) => files[`./fixtures/queues/${name}.json`];
const journeyOf = (spans: Span[]) => buildJourney(spans, [spans.find((s) => s.kind === "server")!.traceId]);

/** The workers that took the items from the lists, and their lines in the list of recent traces. */
const taken = recorded("list-readers");
const summary = (p: Partial<TraceSummary>): TraceSummary => ({
  traceId: "x",
  rootName: "",
  service: "worker",
  startMs: 0,
  durationMs: 0,
  spans: 1,
  running: 0,
  error: false,
  revision: 1,
  ...p,
});
const summaries = taken.map((s) => summary({ traceId: s.traceId, rootName: s.name, startMs: s.startMs, durationMs: s.durationMs }));

const service = (name: string, more: Partial<DetectedService> = {}): DetectedService => ({
  id: `/w/${name}`,
  name,
  path: `/w/${name}`,
  kind: "node",
  framework: null,
  suggestions: [],
  defaultCommand: "npm start",
  venv: null,
  portHint: null,
  ...more,
});
const onlyApi = { "/w/api": { status: "running" as const, port: 4000 } };

let root: Root;
let host: HTMLElement;
let copied: string[];
let render: (steps: JourneyStep[], state?: JourneyState) => Promise<void>;

/** happy-dom has no layout; the journey only draws rows that fit the pane. */
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(340);
  copied = [];
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (text) => void copied.push(text));
  receiver.otelLastSeen.mockReset().mockResolvedValue({ api: 1 });
  receiver.otelRecent.mockReset().mockResolvedValue([]);
  receiver.otelSpans.mockReset().mockResolvedValue([]);
  useStore.setState({
    config: { version: 1, activeWorkspaceId: "w", workspaces: [{ id: "w", root: "/w", name: "w", overrides: {}, manual: [], hidden: [], groups: [] }] },
    detected: [service("api", { otel: true }), service("mailer", { kind: "python" })],
    runtime: { ...onlyApi, "/w/mailer": { status: "running", port: 4003 } },
    toasts: [],
  });
  useFlows.setState({ root: "/w" });
  useMap.setState({ root: "/w", file: emptyTopology(), observed: [], discovery: null });

  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  function Pane({ steps, state }: { steps: JourneyStep[]; state?: JourneyState }) {
    const [scroller, setScroller] = useState<HTMLElement | null>(null);
    const [open, onOpen] = useState<string | null>(null);
    return (
      <div ref={setScroller}>
        <div>
          <JourneyView title="POST /jobs" steps={steps} state={state} scroller={scroller} open={open} onOpen={onOpen} />
        </div>
      </div>
    );
  }
  render = (steps, state) => act(async () => root.render(<Pane steps={steps} state={state} />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const notes = () => [...host.querySelectorAll<HTMLElement>('[role="note"]')];
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
const press = (name: string) => act(async () => button(name)!.click());

describe("where the trail ends", () => {
  it("says so under the step, with lines to copy", async () => {
    await render(journeyOf(recorded("sqs")), "done");
    expect(notes()).toHaveLength(1);
    const row = notes()[0].closest('[role="listitem"]')!;
    expect(row.textContent).toContain('picked up a message from "emails" (SQS)');
    expect(notes()[0].textContent).toContain("so the work that follows isn't shown.");
    // It has a mark of its own, not just a colour.
    expect(notes()[0].querySelector("svg")).not.toBeNull();
    expect(host.querySelector("pre")).toBeNull();

    await press("How to show it");
    expect(button("How to show it")!.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector("pre")!.textContent).toContain("message.MessageAttributes?.traceparent?.StringValue");
    await press("Copy");
    expect(copied).toEqual([host.querySelector("pre")!.textContent]);
    expect(useStore.getState().toasts.map((t) => t.title)).toEqual(["Copied"]);
    vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error("not allowed"));
    await press("Copy");
    expect(useStore.getState().toasts.map((t) => t.title)).toEqual(["Copied", "Couldn't copy"]);
    await press("How to show it");
    expect(host.querySelector("pre")).toBeNull();
  });

  it("says nothing before the journey is over, after it was stopped, or when nobody follows it", async () => {
    const steps = journeyOf(recorded("sqs"));
    for (const state of ["live", "stopped", undefined] as const) {
      await render(steps, state);
      expect(notes()).toEqual([]);
    }
    expect(receiver.otelLastSeen).not.toHaveBeenCalled();
    await render(steps, "waiting");
    expect(notes()).toHaveLength(1);
    // Sent again: a new journey has begun.
    await render(steps, "live");
    expect(notes()).toEqual([]);
  });

  it("goes by the spans that came last", async () => {
    await render(journeyOf(recorded("sqs")), "done");
    await render(journeyOf(recorded("sqs-continued")), "done");
    expect(notes()).toEqual([]);
  });

  it("an answer that comes late doesn't take the place of a newer one", async () => {
    let answer = (_: TraceSummary[]) => {};
    receiver.otelRecent.mockReturnValueOnce(new Promise((done) => (answer = done)));
    receiver.otelSpans.mockResolvedValue([]);
    await render(journeyOf(recorded("python-redis-list")), "done");
    // The spans were read once more, and now the worker is known.
    receiver.otelRecent.mockResolvedValue(summaries);
    receiver.otelSpans.mockResolvedValue(taken);
    await render(journeyOf(recorded("python-redis-list")), "done");
    expect(notes()).toHaveLength(1);
    await act(async () => answer([]));
    expect(notes()).toHaveLength(1);
  });
});

describe("a Redis list", () => {
  it("is a queue when a worker was seen taking the item from it", async () => {
    const steps = journeyOf(recorded("python-redis-list"));
    receiver.otelRecent.mockResolvedValue([
      ...summaries,
      summary({ traceId: "long-ago", rootName: "BRPOP" }),
      summary({ traceId: "other", rootName: "GET /users", startMs: Infinity }),
    ]);
    receiver.otelSpans.mockResolvedValue(taken);
    await render(steps, "done");
    expect(notes()[0].textContent).toContain("A Redis list carries no trace");
    const asked = receiver.otelSpans.mock.calls[0][0] as string[];
    expect(asked).toEqual(expect.arrayContaining([expect.stringMatching(/^[0-9a-f]{32}$/)]));
    expect(asked).not.toContain("long-ago");
    expect(asked).not.toContain("other");
    await press("How to show it");
    expect(host.querySelector("pre")!.textContent).toContain('redis.lpush("jobs", json.dumps({**job, "trace": trace}))');
  });

  it("is one too when the worker is in Node, whose clock can make it seem to take the item just before", async () => {
    const steps = journeyOf(recorded("python-redis-list"));
    const { startMs } = steps.find((s) => s.kind === "cache")!.spans[0];
    receiver.otelRecent.mockResolvedValue([
      summary({ traceId: "just-before", rootName: "redis-BRPOP", startMs: startMs - 100, durationMs: 99.2 }),
      summary({ traceId: "earlier", rootName: "redis-BRPOP", startMs: startMs - 100, durationMs: 98 }),
    ]);
    await render(steps, "done");
    expect(receiver.otelSpans.mock.calls).toEqual([[["just-before"]]]);
  });

  it("isn't one just because an item was added", async () => {
    await render(journeyOf(recorded("python-redis-list")), "done");
    expect(receiver.otelRecent).toHaveBeenCalled();
    expect(receiver.otelSpans).not.toHaveBeenCalled();
    expect(notes()).toEqual([]);
  });
});

const T1 = "a".repeat(32);
const span = (p: Partial<Omit<Span, "attributes">> & { attributes: Record<string, string> }): Span => ({
  traceId: T1,
  spanId: "1".repeat(16),
  parentSpanId: null,
  name: "",
  kind: "client",
  service: "api",
  startMs: 1000,
  durationMs: 5,
  status: "unset",
  statusMessage: null,
  links: [],
  ...p,
  attributes: Object.entries(p.attributes),
});

it("two notes under one step open one by one, also when they read the same", async () => {
  // Python's library keeps the lists to itself, so only the lines differ.
  const commands = ["SET ? ?", "LPUSH ? ?", "RPUSH ? ?", "DEL ?", "EXPIRE ? ?"].map((text, i) =>
    span({ spanId: `${i}`.repeat(16), scope: "opentelemetry.instrumentation.redis", attributes: { "db.system": "redis", "db.statement": text } }),
  );
  receiver.otelRecent.mockResolvedValue(summaries);
  receiver.otelSpans.mockResolvedValue([
    span({ traceId: "b".repeat(32), service: "mailer", attributes: { "db.system": "redis", "db.statement": "BRPOP ? ?" } }),
  ]);
  await render(buildJourney(commands, [T1]), "done");
  expect(notes()).toHaveLength(2);
  await press("How to show it");
  const opened = [...host.querySelectorAll('[role="note"] button')].map((b) => b.getAttribute("aria-expanded")).filter(Boolean);
  expect(opened).toEqual(["true", "false"]);
  expect(host.querySelectorAll("pre")).toHaveLength(1);
});

describe("a service without OpenTelemetry", () => {
  const call = (server: string, port = "4003") =>
    buildJourney(
      [span({ attributes: { "http.request.method": "POST", "server.address": server, "server.port": port, "http.response.status_code": "200" } })],
      [T1],
    );

  it.each(["localhost", "127.0.0.1", "[::1]", "host.docker.internal"])("that was called at %s is named, with how to add it", async (server) => {
    await render(call(server), "done");
    expect(notes()[0].textContent).toContain("Auxin found no OpenTelemetry in mailer, so what it did here isn't shown.");
    await press("How to show it");
    expect(host.querySelector("pre")!.textContent).toContain("opentelemetry-bootstrap -a install");
    // Without it the installed libraries have nowhere to send to.
    expect(host.querySelector("pre")!.textContent).toContain('turn on "Send OpenTelemetry traces to Auxin"');
  });

  it("that runs outside Auxin has lines for its own terminal", async () => {
    useStore.setState({ runtime: { ...onlyApi, "/w/mailer": { status: "running", external: true, port: 4003 } } });
    await render(call("localhost"), "done");
    await press("How to show it");
    expect(host.querySelector("pre")!.textContent).toContain("auxin run -- opentelemetry-instrument");
    expect(host.querySelector("pre")!.textContent).toContain("\nexport OTEL_PYTHON_DISABLED_INSTRUMENTATIONS=");
  });

  it("that runs outside Auxin on Windows has lines for PowerShell", async () => {
    computer.isWindows = true;
    onTestFinished(() => void (computer.isWindows = false));
    useStore.setState({ runtime: { ...onlyApi, "/w/mailer": { status: "running", external: true, port: 4003 } } });
    await render(call("localhost"), "done");
    await press("How to show it");
    expect(host.querySelector("pre")!.textContent).toContain("\n$env:OTEL_PYTHON_DISABLED_INSTRUMENTATIONS = ");
  });

  it("isn't named when another server or no running service of this workspace is at that address", async () => {
    await render(call("mailer.example.com"), "done");
    expect(notes()).toEqual([]);
    await render(call("localhost", "4999"), "done");
    expect(notes()).toEqual([]);
    await act(async () => useStore.setState({ runtime: onlyApi }));
    await render(call("localhost"), "done");
    expect(notes()).toEqual([]);
  });

  it("isn't named when its traces do come, or when it isn't known whether they do", async () => {
    receiver.otelLastSeen.mockResolvedValue({ api: 1, mailer: 2 });
    await render(call("localhost"), "done");
    expect(notes()).toEqual([]);
    receiver.otelLastSeen.mockRejectedValue(new Error("no receiver"));
    await render(call("localhost"), "done");
    expect(notes()).toEqual([]);
    // What the spans tell by themselves still shows.
    await render(journeyOf(recorded("bullmq")), "done");
    expect(notes()[0].textContent).toContain("BullMQ passes the trace on only with its telemetry option");
  });

  it("that shares the queue of an unread message on the map may have picked it up", async () => {
    const sent = span({
      kind: "producer",
      attributes: { "messaging.system": "rabbitmq", "messaging.destination.name": "emails", "server.address": "localhost", "server.port": "5672" },
    });
    const steps = buildJourney([sent], [T1]);
    await render(steps, "waiting");
    expect(notes()).toEqual([]);

    const discovery: Discovery = {
      nodes: [{ key: "rabbitmq", kind: "queue", label: "rabbitmq", tech: "rabbitmq", endpoint: "localhost:5672", evidence: [] }],
      edges: [
        {
          from: "mailer",
          to: "rabbitmq",
          kind: "queue",
          evidence: [{ source: "env", confidence: "inferred", detail: "mailer/.env:1  AMQP_URL=amqp://localhost" }],
        },
      ],
    };
    await act(async () => useMap.setState({ discovery }));
    expect(notes()[0].textContent).toContain("mailer uses RabbitMQ too and sends no traces to Auxin. If it picked this up, that isn't shown.");
    expect(notes()[0].closest('[role="listitem"]')!.textContent).toContain('"emails": nobody seen picking it up yet');
    // One that isn't running picked nothing up.
    await act(async () => useStore.setState({ runtime: onlyApi }));
    expect(notes()).toEqual([]);
  });

  it("isn't taken for one at another server of the same kind, also when you removed the right one from the map", async () => {
    const sent = span({
      kind: "producer",
      attributes: { "messaging.system": "rabbitmq", "messaging.destination.name": "emails", "server.address": "localhost", "server.port": "5672" },
    });
    const server = (key: string, endpoint?: string) => ({ key, kind: "queue" as const, label: key, tech: "rabbitmq", endpoint, evidence: [] });
    const discovery: Discovery = {
      nodes: [server("rabbitmq", "localhost:5672"), server("broker")],
      edges: [{ from: "mailer", to: "broker", kind: "queue", evidence: [{ source: "env", confidence: "inferred", detail: "mailer/.env:1  AMQP_URL" }] }],
    };
    useMap.setState({ discovery });
    await render(buildJourney([sent], [T1]), "waiting");
    expect(notes()).toEqual([]);
    await act(async () => useMap.setState({ file: { ...emptyTopology(), removed: ["rabbitmq"] } }));
    expect(notes()).toEqual([]);
  });
});
