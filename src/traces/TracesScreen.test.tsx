// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  saveConfig: vi.fn(async () => undefined),
  otelRecent: vi.fn(),
  otelLastSeen: vi.fn(),
  otelSpans: vi.fn(),
  otelTrace: vi.fn(),
}));
vi.mock("../lib/api", () => ({ api }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { ServiceView } from "../components/ServiceView";
import { Sidebar } from "../components/Sidebar";
import type { Span, TraceSummary } from "../lib/api";
import type { DetectedService, ServiceOverride } from "../lib/types";
import { useStore } from "../state/store";
import { TracesScreen } from "./TracesScreen";

const NOW = new Date(2026, 0, 5, 14, 3, 22).getTime();
const A = "a".repeat(32);
const B = "b".repeat(32);

const summary = (p: Partial<TraceSummary>): TraceSummary => ({
  traceId: A,
  rootName: "POST /orders",
  service: "web",
  startMs: NOW,
  durationMs: 20,
  spans: 1,
  running: 0,
  error: false,
  revision: 1,
  ...p,
});
const span = (p: Partial<Span> & { spanId: string }): Span => ({
  traceId: A,
  parentSpanId: null,
  name: p.spanId,
  kind: "server",
  service: "web",
  startMs: NOW,
  durationMs: 10,
  status: "unset",
  statusMessage: null,
  attributes: [],
  links: [],
  ...p,
});

let root: Root;
let host: HTMLElement;
const text = () => host.textContent ?? "";
const buttons = () => [...host.querySelectorAll("button")];
const button = (label: string) => buttons().find((b) => b.textContent?.includes(label) || b.getAttribute("aria-label") === label)!;
const click = (label: string) => act(async () => button(label).click());
/** Lets `ms` pass, with the reads and renders that fall in it. */
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function setServices(detected: (Partial<DetectedService> & { id: string })[], overrides: Record<string, ServiceOverride> = {}) {
  useStore.setState({
    detected: detected.map((d) => ({
      name: d.id,
      path: `/w/${d.id}`,
      kind: "node",
      framework: null,
      suggestions: [],
      defaultCommand: null,
      venv: null,
      portHint: null,
      ...d,
    })),
    config: { version: 1, activeWorkspaceId: "w", workspaces: [{ id: "w", root: "/w", name: "w", overrides, manual: [], hidden: [], groups: [] }] },
    runtime: {},
    view: { type: "overview" },
    otel: { port: 4318, fallback: false, error: null, spans: 0 },
  });
}
async function mount(ui: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(ui));
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.clearAllMocks();
  // happy-dom has no layout, and the journey only draws rows that fit its pane.
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  api.otelRecent.mockResolvedValue([]);
  api.otelLastSeen.mockResolvedValue({});
  api.otelSpans.mockResolvedValue([]);
  api.otelTrace.mockResolvedValue(null);
  setServices([{ id: "web", otel: true }]);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("which services send traces", () => {
  /** What the Services section says about each service. */
  async function health() {
    await mount(<TracesScreen />);
    await click("Services");
    return Object.fromEntries([...host.querySelectorAll("[data-service]")].map((r) => [r.getAttribute("data-service"), r.textContent]));
  }

  it("tells the four cases apart in words", async () => {
    setServices([{ id: "web", otel: true }, { id: "worker", otel: true }, { id: "legacy" }, { id: "billing", otel: true, otelEndpoint: true }]);
    api.otelLastSeen.mockResolvedValue({ web: NOW - 5000 });
    const said = await health();
    expect(said.web).toContain("Receiving traces");
    expect(said.web).toContain("5s ago");
    expect(said.worker).toContain("Set up, nothing received yet");
    expect(said.legacy).toContain("No OpenTelemetry found");
    expect(said.billing).toContain("Sends traces somewhere else");
  });

  it("goes by the settings in Auxin", async () => {
    setServices(
      [
        { id: "billing", otel: true, otelEndpoint: true },
        { id: "muted", otel: true },
        { id: "forced" },
        { id: "planner", langfuse: true },
        { id: "coder", langfuse: true, langfuseKeys: true },
        { id: "critic", langfuse: true, langfuseKeys: true },
      ],
      { billing: { otel: true }, muted: { otel: false }, forced: { otel: true }, planner: { langfuse: "receive" }, critic: { langfuse: "proxy" } },
    );
    const said = await health();
    for (const id of ["billing", "forced", "planner", "critic"]) expect(said[id], id).toContain("Set up, nothing received yet");
    // It has an SDK, so "No OpenTelemetry found" would be wrong.
    expect(said.muted).toContain("Turned off in Auxin");
    expect(said.coder).toContain("Sends traces somewhere else");
  });

  it("knows a service by the name in its spans, and mentions names it can't place", async () => {
    // What came in counts more than what the files say.
    setServices([{ id: "billing", otelServiceName: "billing-prod" }, { id: "worker" }], { worker: { name: "Email worker" } });
    api.otelLastSeen.mockResolvedValue({ "Billing-Prod": NOW, "email worker": NOW, checkout: NOW });
    const said = await health();
    expect(said.billing).toContain("Receiving traces");
    expect(said.worker).toContain("Receiving traces");
    expect(text()).toContain("checkout");
    expect(said.billing + said.worker).not.toContain("checkout");
  });

  it("names only the latest few when many can't be placed", async () => {
    const runs = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`run-${i}`, NOW - 60_000 - i]));
    api.otelLastSeen.mockResolvedValue({ ...runs, checkout: NOW });
    await health();
    expect(text()).toContain("Traces also came from checkout, run-0, run-1,");
    expect(text()).toContain("run-8 and 21 more");
    expect(text()).not.toContain("run-9");
  });

  it("notices when the first spans come in", async () => {
    await health();
    expect(text()).toContain("nothing received yet");
    api.otelLastSeen.mockResolvedValue({ web: NOW + 1000 });
    await pass(3000);
    expect(text()).toContain("Receiving traces");
  });

  it("opens a service", async () => {
    await health();
    await click("web");
    expect(useStore.getState().view).toEqual({ type: "service", id: "web" });
  });

  it("is also said in the service's own settings", async () => {
    await mount(<ServiceView id="web" />);
    expect(text()).toContain("Set up, nothing received yet");
    api.otelLastSeen.mockResolvedValue({ web: NOW });
    await pass(3000);
    expect(text()).toContain("Receiving traces");

    // The setting itself says why the receiver is off; "set up" would be wrong.
    await act(async () => useStore.setState({ otel: { port: null, fallback: false, error: "OTLP receiver is off: port in use", spans: 0 } }));
    expect(text()).toContain("OTLP receiver is off: port in use");
    expect(text()).not.toContain("Receiving traces");
  });
});

describe("recent traces", () => {
  const row = (name: string) => button(name).textContent ?? "";
  const openLines = () => [...host.querySelectorAll('[aria-label="Recent traces"] [aria-expanded="true"]')].map((b) => b.textContent);
  let revision = 1;
  /**
   * The lines of the list from now on, and traces that are kept but have no line. Like the real backend, it gives new
   * objects on every read, and another revision when there is something new.
   */
  function kept(lines: TraceSummary[], unlisted: (TraceSummary & { line: string })[] = []) {
    revision++;
    lines = lines.map((t) => ({ ...t, revision }));
    const all = [...lines.map((t) => ({ ...t, line: t.traceId })), ...unlisted.map((t) => ({ ...t, revision }))];
    api.otelRecent.mockImplementation(async () => structuredClone(lines));
    api.otelTrace.mockImplementation(async (id: string) => structuredClone(all.find((t) => t.traceId === id) ?? null));
  }
  const spansFrom = (byTrace: Record<string, Span[]>) =>
    api.otelSpans.mockImplementation(async (ids: string[]) => structuredClone(ids.flatMap((id) => byTrace[id] ?? [])));

  it("lists what each one was, whose it was and whether it failed, in the backend's order", async () => {
    setServices([{ id: "web", otelServiceName: "web-prod" }], { web: { name: "Website" } });
    api.otelRecent.mockResolvedValue([
      summary({ service: "web-prod", spans: 5, durationMs: 1234.4 }),
      summary({ traceId: B, rootName: "nightly report", service: "cron", startMs: NOW - 60_000, error: true }),
    ]);
    await mount(<TracesScreen />);
    expect(row("POST /orders")).toContain("14:03:22");
    expect(row("POST /orders")).toContain("Website");
    expect(row("POST /orders")).toContain("5 spans");
    expect(row("POST /orders")).toContain("1.23s");
    expect(row("POST /orders")).not.toContain("error");
    expect(row("nightly report")).toContain("14:02:22");
    expect(row("nightly report")).toContain("cron");
    expect(row("nightly report")).toContain("1 span");
    expect(row("nightly report")).not.toContain("1 spans");
    expect(row("nightly report")).toContain("Has errors");
    expect(text().indexOf("POST /orders")).toBeLessThan(text().indexOf("nightly report"));
  });

  it("opens one with all its spans, and closes it", async () => {
    api.otelRecent.mockResolvedValue([summary({ spans: 2 })]);
    api.otelSpans.mockResolvedValue([span({ spanId: "POST /orders" }), span({ spanId: "INSERT orders", kind: "client", parentSpanId: "POST /orders" })]);
    await mount(<TracesScreen />);
    expect(text()).not.toContain("INSERT orders");
    await click("POST /orders");
    expect(api.otelSpans).toHaveBeenCalledWith([A]);
    expect(text()).toContain("INSERT orders");
    await click("Close trace");
    expect(text()).not.toContain("INSERT orders");
    expect(text()).toContain("POST /orders");
  });

  it("reads an open trace again only when it changed, and keeps what was dropped since", async () => {
    kept([summary({})]);
    spansFrom({ [A]: [span({ spanId: "POST /orders" })] });
    await mount(<TracesScreen />);
    await click("POST /orders");
    await pass(10_000);
    expect(api.otelRecent.mock.calls.length).toBeGreaterThan(3);
    expect(api.otelSpans).toHaveBeenCalledTimes(1);

    kept([summary({ spans: 2 })]);
    spansFrom({ [A]: [span({ spanId: "INSERT orders" })] });
    await pass(3000);
    expect(api.otelSpans).toHaveBeenCalledTimes(2);
    expect(text()).toContain("INSERT orders");
    expect(host.querySelectorAll('[aria-label="OpenTelemetry spans"] button')).toHaveLength(2);

    // No longer kept, because of newer traces: what was read stays on screen.
    kept([]);
    spansFrom({});
    await pass(3000);
    expect(text()).toContain("INSERT orders");
  });

  it("follows an open trace that became part of its sender's line", async () => {
    // The worker's spans came first, so its trace had a line of its own.
    const worker = summary({ traceId: B, rootName: "orders process", service: "worker" });
    const process = span({ traceId: B, spanId: "orders process", kind: "consumer" });
    kept([worker]);
    spansFrom({ [B]: [process] });
    await mount(<TracesScreen />);
    await click("orders process");

    kept([summary({ spans: 2 })], [{ ...worker, spans: 2, line: A }]);
    await pass(3000);
    expect(openLines()).toEqual([expect.stringContaining("POST /orders")]);

    kept([summary({ spans: 3, error: true })], [{ ...worker, spans: 3, error: true, line: A }]);
    spansFrom({ [B]: [process, span({ traceId: B, spanId: "charge card", status: "error" })] });
    await pass(3000);
    expect(text()).toContain("charge card");
    const reads = api.otelSpans.mock.calls.length;
    await pass(10_000);
    expect(api.otelSpans).toHaveBeenCalledTimes(reads);

    await click("POST /orders");
    expect(openLines()).toEqual([]);
    expect(text()).not.toContain("charge card");
  });

  it("follows an open trace that newer ones pushed out of the list", async () => {
    kept([summary({})]);
    spansFrom({ [A]: [span({ spanId: "POST /orders" })] });
    await mount(<TracesScreen />);
    await click("POST /orders");
    kept([summary({ traceId: B, rootName: "nightly report" })], [{ ...summary({ spans: 2 }), line: A }]);
    spansFrom({ [A]: [span({ spanId: "INSERT orders" })] });
    await pass(3000);
    expect(text()).toContain("INSERT orders");
    expect(openLines()).toEqual([]);
  });

  it("shows only the second trace when another one is opened after it", async () => {
    kept([summary({}), summary({ traceId: B, rootName: "nightly report" })]);
    spansFrom({ [A]: [span({ spanId: "INSERT orders" })], [B]: [span({ traceId: B, spanId: "send mails" })] });
    await mount(<TracesScreen />);
    await click("POST /orders");
    expect(text()).toContain("INSERT orders");
    await click("nightly report");
    expect(openLines()).toEqual([expect.stringContaining("nightly report")]);
    expect(text()).toContain("send mails");
    expect(text()).not.toContain("INSERT orders");
    await pass(3000);
    expect(text()).not.toContain("INSERT orders");
  });

  it("says when an opened trace is more than it shows", async () => {
    api.otelRecent.mockResolvedValue([summary({ spans: 2 }), summary({ traceId: B, rootName: "queue mails", spans: 301, error: true })]);
    api.otelSpans.mockImplementation(async ([traceId]: string[]) => [span({ traceId, spanId: "one" }), span({ traceId, spanId: "two", status: "error" })]);
    await mount(<TracesScreen />);
    await click("POST /orders");
    expect(text()).not.toContain("Shows");
    await click("queue mails");
    // Not in what order they are shown, which the failed ones don't come first in.
    expect(text()).toContain("Shows 2 of 301 spans. Failed work is the last to be left out.");
  });

  describe("while more come in", () => {
    const HEAD = 32;
    const ROW = 30;
    const list = () => host.querySelector<HTMLElement>('[aria-label="Recent traces"]')!;
    const line = (label: string) => [...list().querySelectorAll<HTMLElement>("[aria-expanded]")].find((b) => b.textContent?.includes(label))!;
    const topOf = (el: HTMLElement) => HEAD + [...list().querySelectorAll("[aria-expanded]")].indexOf(el) * ROW - list().scrollTop;
    const named = (names: string[]) => names.map((rootName, i) => summary({ traceId: rootName, rootName, startMs: NOW - i * 1000 }));
    /** Newest first: "0." and later ones began before all of these. */
    const old = Array.from({ length: 40 }, (_, i) => summary({ traceId: `${i}`, rootName: `job ${i}.`, startMs: NOW - (i + 9) * 1000 }));
    let under: Element | null;

    beforeEach(() => {
      under = null;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const [top, height] =
          this === list() ? [0, 600] : this.tagName === "HEADER" ? [0, HEAD] : this.closest("[aria-expanded]") ? [topOf(this), ROW] : [0, 0];
        return { top, height, bottom: top + height } as DOMRect;
      });
      document.elementFromPoint = () => under;
      api.otelRecent.mockResolvedValue(old);
    });
    const point = (label: string) =>
      act(() => {
        under = line(label);
        list().dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 5, clientY: 5 }));
      });
    const scrollTo = (top: number) =>
      act(() => {
        list().scrollTop = top;
        list().dispatchEvent(new Event("scroll"));
      });

    it.each<[string, () => unknown]>([
      ["under the pointer", () => point("job 3.")],
      ["with the focus", () => act(() => line("job 3.").focus())],
    ])("the line %s stays where it is, also when scrolled down", async (_, choose) => {
      await mount(<TracesScreen />);
      for (const top of [0, 60]) {
        scrollTo(top);
        await choose();
        const before = topOf(line("job 3."));
        api.otelRecent.mockResolvedValue([...named([`a${top}`, `b${top}`]), ...old]);
        await pass(2000);
        expect(text()).toContain(`a${top}`);
        expect(topOf(line("job 3."))).toBe(before);
        expect(button("2 new traces")).toBeDefined();
        api.otelRecent.mockResolvedValue(old);
        await pass(2000);
      }
    });

    it("says how many came in out of sight, until they are looked at", async () => {
      await mount(<TracesScreen />);
      await point("job 3.");
      api.otelRecent.mockResolvedValue([...named(["newer"]), ...old]);
      await pass(2000);
      expect(button("1 new trace")).toBeDefined();
      list().scrollTo = (({ top }: { top: number }) => scrollTo(top)) as typeof scrollTo & Element["scrollTo"];
      await click("1 new trace");
      expect(list().scrollTop).toBe(0);
      expect(text()).not.toContain("new trace");
    });

    it("shows new ones at once when nobody is on a line", async () => {
      await mount(<TracesScreen />);
      api.otelRecent.mockResolvedValue([...named(["newer"]), ...old]);
      await pass(2000);
      expect(topOf(line("newer"))).toBe(HEAD);
      expect(text()).not.toContain("new trace");
    });
  });

  describe("with the keyboard", () => {
    const opened = () => host.querySelector<HTMLElement>('[aria-label="Opened trace"]')!;
    const press = async (label: string) => {
      button(label).focus();
      await click(label);
    };
    const escape = () => act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    beforeEach(() => {
      kept([summary({ traceId: B, rootName: "nightly report" }), summary({})]);
      spansFrom({ [A]: [span({ spanId: "INSERT orders" })], [B]: [span({ traceId: B, spanId: "send mails" })] });
    });

    it("an opened trace has the focus, and gives it back to its line when it's closed", async () => {
      await mount(<TracesScreen />);
      await press("POST /orders");
      expect(document.activeElement).toBe(button("Close trace"));
      // It stays where it is while the trace grows.
      const step = opened().querySelector<HTMLElement>('[role="listitem"] button')!;
      act(() => step.focus());
      kept([summary({ traceId: B, rootName: "nightly report" }), summary({ spans: 2 })]);
      await pass(3000);
      expect(document.activeElement).toBe(step);

      await escape();
      expect(opened()).toBeNull();
      expect(document.activeElement).toBe(button("POST /orders"));

      await press("POST /orders");
      await click("Close trace");
      expect(document.activeElement).toBe(button("POST /orders"));
      // The same key that opened it.
      await press("POST /orders");
      await press("POST /orders");
      expect(document.activeElement).toBe(button("POST /orders"));
    });

    it("the list has the focus when that line is gone", async () => {
      await mount(<TracesScreen />);
      await press("POST /orders");
      kept([summary({ traceId: B, rootName: "nightly report" })], [{ ...summary({}), line: A }]);
      await pass(3000);
      await escape();
      expect(document.activeElement).toBe(button("nightly report"));
    });
  });

  describe("an opened trace", () => {
    const journey = () => [...host.querySelectorAll('[aria-label="Journey"] [role="listitem"]')].map((r) => r.textContent ?? "");
    const headerOf = () => host.querySelector('[aria-label="Journey"] header')?.textContent ?? "";
    const waterfall = () => host.querySelector('[aria-label="OpenTelemetry spans"]')?.textContent ?? "";
    const queue: [string, string][] = [
      ["messaging.system", "kafka"],
      ["messaging.destination.name", "invoices"],
    ];
    const route: [string, string][] = [
      ["http.request.method", "POST"],
      ["http.route", "/orders"],
    ];
    const request = span({ spanId: "POST /orders", attributes: route, durationMs: 40 });
    const sent = span({ spanId: "invoices send", parentSpanId: "POST /orders", kind: "producer", startMs: NOW + 5, durationMs: 2, attributes: queue });
    const read = span({
      traceId: B,
      spanId: "invoices process",
      service: "worker",
      kind: "consumer",
      startMs: NOW + 50,
      durationMs: 30,
      attributes: queue,
      links: [{ traceId: A, spanId: "invoices send" }],
    });

    it("is told in plain steps, with all its spans below", async () => {
      api.otelRecent.mockResolvedValue([summary({ spans: 3 })]);
      api.otelSpans.mockResolvedValue([request, sent, read]);
      await mount(<TracesScreen />);
      await click("POST /orders");
      expect(journey()).toEqual([
        expect.stringContaining("received POST /orders"),
        expect.stringContaining('sent a message to "invoices" (Kafka)'),
        expect.stringContaining('waited 43 ms in "invoices"'),
        expect.stringContaining('picked up a message from "invoices" (Kafka)'),
      ]);
      expect(headerOf()).toContain("80ms");
      expect(text()).toContain("3 from OpenTelemetry");
      expect(text().indexOf("picked up a message")).toBeLessThan(text().indexOf("invoices process"));
      // A step opens here too.
      await act(async () => [...host.querySelectorAll<HTMLElement>('[aria-label="Journey"] button')][1].click());
      expect(journey()[1]).toContain("Log lines");
    });

    it("of a worker has its sender's part too, which isn't called work that it started", async () => {
      api.otelRecent.mockResolvedValue([summary({ traceId: B, rootName: "invoices process", service: "worker", spans: 3 })]);
      api.otelSpans.mockResolvedValue([request, sent, read]);
      await mount(<TracesScreen />);
      await click("invoices process");
      expect(journey()[0]).toContain("received POST /orders");
      expect(waterfall()).toMatch(/^invoices process.*connected.*POST \/orders/);
      expect(waterfall()).not.toContain("started from");
    });

    it("says what is still running, in the list as well, until it ends", async () => {
      const job = { ...read, durationMs: 0, inProgress: true };
      kept([summary({ spans: 3, running: 1, durationMs: 40 }), summary({ traceId: "c".repeat(32), rootName: "nightly report" })]);
      spansFrom({ [A]: [request, sent, job] });
      await mount(<TracesScreen />);
      expect(row("POST /orders")).toContain("Running");
      // How long it takes isn't known yet.
      expect(row("POST /orders")).not.toContain("40ms");
      expect(row("nightly report")).not.toContain("Running");
      expect(row("nightly report")).toContain("20ms");
      await click("POST /orders");
      expect(headerOf()).toContain("Still running");
      expect(journey()[3]).toContain("working on it…");
      expect(waterfall()).toMatch(/invoices process.*running$/);

      // It ends within the time the others took, so nothing else about the line changes.
      kept([summary({ spans: 3, running: 0, durationMs: 40 })]);
      spansFrom({ [A]: [request, sent, { ...read, startMs: NOW + 10, durationMs: 5 }] });
      await pass(3000);
      expect(row("POST /orders")).not.toContain("Running");
      expect(row("POST /orders")).toContain("40ms");
      expect(headerOf()).not.toContain("Still running");
      expect(text()).not.toMatch(/working on it|running/);
    });

    it("of a worker doesn't call its sender's other messages unread once somebody read them", async () => {
      const mails = span({ ...sent, spanId: "emails send", attributes: [queue[0], ["messaging.destination.name", "emails"]] });
      const worker = summary({ traceId: B, rootName: "invoices process", service: "worker", spans: 4 });
      kept([worker]);
      spansFrom({ [B]: [request, sent, mails, read] });
      await mount(<TracesScreen />);
      await click("invoices process");
      expect(journey().filter((step) => step.includes("nobody"))).toEqual(['"emails": nobody seen picking it up yet']);

      // Its reader isn't part of this trace, so nothing else about it changes.
      kept([worker]);
      spansFrom({ [B]: [request, sent, { ...mails, readElsewhere: true }, read] });
      await pass(3000);
      expect(journey().join()).toContain('sent a message to "emails" (Kafka)');
      expect(journey().join()).not.toContain("nobody seen picking it up");
    });

    it("doesn't wait for a message that nobody reads", async () => {
      api.otelRecent.mockResolvedValue([summary({ spans: 2 })]);
      api.otelSpans.mockResolvedValue([request, sent]);
      await mount(<TracesScreen />);
      await click("POST /orders");
      expect(journey()[2]).toContain("nobody seen picking it up yet");
      expect(headerOf()).not.toMatch(/Still|Finished/);
    });
  });

  describe("where an opened trace's trail ends", () => {
    const notes = () => [...host.querySelectorAll('[role="note"]')].map((n) => n.textContent ?? "");
    const http = (id: string, p: Partial<Span> = {}) => span({ spanId: id, attributes: [["http.request.method", "POST"]], ...p });
    const push = span({
      spanId: "LPUSH",
      parentSpanId: "request",
      kind: "client",
      startMs: NOW + 1,
      durationMs: 1,
      attributes: [
        ["db.system.name", "redis"],
        ["db.query.text", "LPUSH jobs [1 other arguments]"],
      ],
    });
    const open = async (...spans: Span[]) => {
      kept([summary({ spans: spans.length })]);
      spansFrom({ [A]: spans });
      await mount(<TracesScreen />);
      await click("POST /orders");
    };

    it("is explained once it's over: 6 s after the last span can have come", async () => {
      await open(http("request"), push);
      expect(text()).toContain("added an item to jobs in redis");
      await pass(10_000);
      expect(notes()).toEqual([]);
      expect(text()).not.toContain("Finished");
      await pass(1500);
      expect(notes()).toEqual([expect.stringContaining(" carries no trace.")]);
      expect(text()).toContain("Finished in 10ms");
    });

    it("is explained at once for an older one, until something new comes", async () => {
      vi.setSystemTime(NOW + 60_000);
      await open(http("request"), push);
      await pass(0);
      expect(notes()).toHaveLength(1);
      // The worker was busy for a minute, and has the lines.
      kept([summary({ spans: 3 })]);
      const work = { spanId: "resize", parentSpanId: "request", kind: "internal" as const, service: "worker" };
      spansFrom({ [A]: [span({ ...work, startMs: NOW + 50, durationMs: 62_000 })] });
      await pass(3000);
      expect(text()).toContain("resize");
      expect(notes()).toEqual([]);
      expect(text()).not.toContain("Finished");
      await pass(12_000);
      expect(notes()).toEqual([]);
      expect(text()).toContain("Finished in 62.05s");
    });

    it("isn't while a request is still going, which sends its own span last", async () => {
      await open(push);
      await pass(60_000);
      expect(notes()).toEqual([]);
      expect(text()).not.toContain("Finished");
    });

    it("isn't while something is still running", async () => {
      await open(http("request"), push, span({ spanId: "job", service: "worker", durationMs: 0, inProgress: true }));
      await pass(60_000);
      expect(notes()).toEqual([]);
      expect(text()).toContain("Still running");
    });

    it("also is for a request from a program that sends no traces, such as a browser", async () => {
      await open(http("request", { parentSpanId: "fetch" }), push);
      await pass(12_000);
      expect(notes()).toHaveLength(1);
    });
  });

  it("shows the trace clicked last, whichever answer comes first", async () => {
    api.otelRecent.mockResolvedValue([summary({}), summary({ traceId: B, rootName: "nightly report" })]);
    let answerA = (_: Span[]) => {};
    api.otelSpans.mockImplementation(([id]: string[]) =>
      id === A ? new Promise((done) => (answerA = done)) : Promise.resolve([span({ traceId: B, spanId: "send mails" })]),
    );
    await mount(<TracesScreen />);
    await click("POST /orders");
    await click("nightly report");
    await act(async () => answerA([span({ spanId: "INSERT orders" })]));
    expect(text()).toContain("send mails");
    expect(text()).not.toContain("INSERT orders");
  });

  it("says when a trace is gone or can't be read", async () => {
    api.otelRecent.mockResolvedValue([summary({}), summary({ traceId: B, rootName: "nightly report" })]);
    await mount(<TracesScreen />);
    await click("POST /orders");
    expect(text()).toContain("no longer kept");
    api.otelSpans.mockRejectedValue("backend gone");
    await click("nightly report");
    expect(text()).toContain("backend gone");
  });

  it("keeps the list when a read fails", async () => {
    api.otelRecent.mockResolvedValue([summary({})]);
    await mount(<TracesScreen />);
    api.otelRecent.mockRejectedValue("busy");
    await pass(3000);
    expect(text()).toContain("POST /orders");
    api.otelRecent.mockResolvedValue([summary({ rootName: "GET /later" })]);
    await pass(3000);
    expect(text()).toContain("GET /later");
  });

  it("asks only while the screen is open, one read at a time", async () => {
    await mount(<TracesScreen />);
    let answer = (_: TraceSummary[]) => {};
    api.otelRecent.mockImplementation(() => new Promise((done) => (answer = done)));
    await pass(20_000);
    expect(api.otelRecent).toHaveBeenCalledTimes(2);
    await act(async () => answer([]));
    await pass(3000);
    expect(api.otelRecent).toHaveBeenCalledTimes(3);

    act(() => root.render(null));
    await act(async () => answer([]));
    await pass(20_000);
    expect(api.otelRecent).toHaveBeenCalledTimes(3);
  });

  it("explains an empty list, with where traces can be sent and who does", async () => {
    await mount(<TracesScreen />);
    expect(text()).toContain("No traces yet");
    expect(text()).toContain("http://127.0.0.1:4318");
    expect(text()).toContain("Set up, nothing received yet");
  });

  it("says when the receiver isn't running instead of waiting for traces", async () => {
    useStore.setState({ otel: { port: null, fallback: false, error: "OTLP receiver is off: port in use", spans: 0 } });
    await mount(<TracesScreen />);
    expect(text()).toContain("OTLP receiver is off: port in use");
    expect(text()).not.toContain("No traces yet");
    await pass(5000);
    expect(api.otelRecent).not.toHaveBeenCalled();
  });

  it("is reached from the sidebar", async () => {
    await mount(<Sidebar />);
    await click("Traces");
    expect(useStore.getState().view).toEqual({ type: "traces" });
  });
});
