// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({ api: { saveConfig: vi.fn(async () => undefined) } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { Span } from "../lib/api";
import type { DetectedService } from "../lib/types";
import { appendLogs, clearLogs } from "../state/logs";
import { useStore } from "../state/store";
import aiSdk6 from "./fixtures/ai/ai-sdk-6.json";
import aiSdk7 from "./fixtures/ai/ai-sdk-7.json";
import openinference from "./fixtures/ai/openinference-0.1.json";
import pydanticAi from "./fixtures/ai/pydantic-ai-2.json";
import { buildJourney, type JourneyStep } from "./journey";
import { JourneyView, type JourneyViewProps } from "./JourneyView";

const T1 = "a".repeat(32);
const span = (p: Partial<Span> & { spanId: string }): Span => ({
  traceId: T1,
  parentSpanId: null,
  name: p.spanId,
  kind: "internal",
  service: "orders",
  startMs: 1000,
  durationMs: 10,
  status: "unset",
  statusMessage: null,
  attributes: [],
  links: [],
  ...p,
});
/** A step as the journey tells it. The view gets steps, so running work can be shown too. */
const step = (id: string, p: Partial<JourneyStep> = {}): JourneyStep => ({
  id: `${T1}:${id}`,
  parentId: null,
  depth: 0,
  kind: "work",
  service: "orders",
  text: id,
  startMs: 1000,
  endMs: 1012,
  state: "ok",
  count: 1,
  spans: [span({ spanId: id })],
  ...p,
});
const unread = (queue: string) =>
  step(`${queue}:unread`, {
    kind: "wait",
    text: "nobody seen picking it up yet",
    target: { kind: "queue", tech: "sqs", label: queue },
    state: "running",
    endMs: null,
    spans: [],
  });

/* happy-dom has no layout, so rows get the heights they have on screen, one under the other. */
const PANE = 340;
let HEAD = 32;
/** Where the inside of the pane is on the page, and the border above it. */
let PAGE = 0;
let BORDER = 0;
const lineOf = (row: Element) => (row.textContent?.includes("Failed") ? 46 : 28);
const heightOf = (row: Element) => (row.querySelector('[aria-expanded="true"]') ? 200.5 : lineOf(row));
const topOf = (row: HTMLElement) => {
  const gapAbove = (el: Element) => parseFloat((el as HTMLElement).style.marginTop || "0");
  let top = HEAD + parseFloat(row.parentElement!.style.paddingTop || "0") + gapAbove(row);
  for (let el = row.previousElementSibling; el; el = el.previousElementSibling) top += heightOf(el) + gapAbove(el);
  return top - pane().scrollTop;
};
let under: Element | null = null;
beforeEach(() => {
  vi.useFakeTimers({ now: 5000 });
  under = null;
  HEAD = 32;
  PAGE = 0;
  BORDER = 0;
  vi.spyOn(HTMLElement.prototype, "clientTop", "get").mockImplementation(function (this: HTMLElement) {
    return this.id === "pane" ? BORDER : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.getAttribute("role") === "listitem" ? Math.round(heightOf(this)) : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.id === "pane" ? PANE : 0;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const row = this.closest<HTMLElement>('[role="listitem"]');
    const top = row ? topOf(row) : this.id === "pane" ? -BORDER : 0;
    const height = row ? (this.closest("button") ? lineOf(row) : heightOf(row)) : this.id === "pane" ? BORDER + PANE : this.tagName === "HEADER" ? HEAD : 0;
    return { top: PAGE + top, bottom: PAGE + top + height, height } as DOMRect;
  });
  document.elementFromPoint = () => under;
});

let root: Root;
let host: HTMLElement;
let update: (p: Partial<JourneyViewProps>) => void;

function mount(props: Partial<JourneyViewProps> & { steps: JourneyStep[] }) {
  function Pane() {
    const [scroller, setScroller] = useState<HTMLElement | null>(null);
    const [open, onOpen] = useState<string | null>(null);
    const [p, setP] = useState(props);
    update = (next) => setP((x) => ({ ...x, ...next }));
    return (
      <div id="pane" ref={setScroller}>
        <div>
          <JourneyView title="POST /orders" scroller={scroller} open={open} onOpen={onOpen} {...p} />
        </div>
      </div>
    );
  }
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<Pane />));
}
/** Also lets the page settle: what holds a row in place reacts to the change on screen, and a browser reports the scrolling. */
const show = async (p: Partial<JourneyViewProps>) => {
  const before = pane().scrollTop;
  await act(async () => {
    update(p);
    await vi.advanceTimersByTimeAsync(0);
  });
  if (pane().scrollTop !== before) scrollTo(pane().scrollTop);
};
const scrollTo = (top: number) =>
  act(() => {
    pane().scrollTop = top;
    pane().dispatchEvent(new Event("scroll"));
  });
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  clearLogs(["/w/orders", "/w/mail"]);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const pane = () => host.querySelector<HTMLElement>("#pane")!;
const rows = () => [...host.querySelectorAll<HTMLElement>('[role="listitem"]')];
const row = (text: string) => rows().find((r) => r.textContent?.includes(text))!;
const press = (text: string) =>
  act(async () => {
    const button = row(text).querySelector("button")!;
    button.focus();
    button.click();
    await vi.advanceTimersByTimeAsync(0);
  });
const isOpen = (text: string) => row(text).querySelector("button")!.getAttribute("aria-expanded") === "true";
const head = () => host.querySelector("header")!.textContent ?? "";
const said = () => host.querySelector('[role="status"]')!.textContent ?? "";
const point = (at: Element | null) =>
  act(() => {
    under = at;
    pane().dispatchEvent(new PointerEvent(at ? "pointermove" : "pointerleave", { bubbles: true, clientX: 5, clientY: 5 }));
  });

const detected = (name: string): DetectedService => ({
  id: `/w/${name}`,
  name,
  path: `/w/${name}`,
  kind: "node",
  framework: null,
  suggestions: [],
  defaultCommand: "npm start",
  venv: null,
  portHint: null,
});
beforeEach(() =>
  useStore.setState({
    config: { version: 1, activeWorkspaceId: "w", workspaces: [{ id: "w", root: "/w", name: "w", overrides: {}, manual: [], hidden: [], groups: [] }] },
    detected: [detected("orders"), detected("mail")],
    runtime: {},
  }),
);

describe("a step's state", () => {
  it("has an icon and words, not just a colour", () => {
    mount({
      state: "live",
      steps: [
        step("read user:42 from redis"),
        step("saved in postgres (INSERT users)", { state: "error", error: "duplicate key" }),
        step("called api.stripe.com (POST)", { state: "error" }),
        step("picked up a message", { state: "running", endMs: null }),
        unread("emails"),
      ],
    });
    expect(rows().every((r) => r.querySelector("svg"))).toBe(true);
    const icons = rows().map((r) => r.querySelector("svg")!.innerHTML);
    expect(icons[0]).not.toBe(icons[1]);
    expect(icons[1]).not.toBe(icons[3]);

    expect(row("user:42").textContent).toContain("Done");
    expect(row("INSERT users").textContent).toContain("Failed: duplicate key");
    expect(row("stripe").textContent).toContain("Failed");
    expect(row("stripe").textContent).not.toContain("Failed:");
    expect(row("picked up").textContent).toContain("working on it…");
    expect(row("nobody").textContent).toContain('"emails": nobody seen picking it up yet');
  });

  it("shows how long it took, and counts up while it runs", async () => {
    mount({
      state: "live",
      steps: [
        step("first", { endMs: 1012.4 }),
        step("quick", { endMs: 1000.3 }),
        step("slow", { endMs: 2250 }),
        step("current", { state: "running", startMs: 4000, endMs: null }),
      ],
    });
    expect(row("first").textContent).toContain("12ms");
    expect(row("quick").textContent).toContain("<1ms");
    expect(row("slow").textContent).toContain("1.25s");
    expect(row("current").textContent).toContain("1.0s");
    await pass(70_000);
    expect(row("current").textContent).toContain("1m 11s");
    // Nobody is looking any more, so how long it ran in the end isn't known.
    await show({ state: "waiting" });
    expect(row("current").textContent).not.toContain("1m");
    expect(row("current").textContent).toContain("not finished");
  });

  it("says how many commands a collapsed step stands for", () => {
    mount({ steps: [step("ran commands in redis", { count: 1300 }), step("read user:42 from redis")] });
    expect(row("ran commands").textContent).toContain("× 1,300");
    expect(row("user:42").textContent).not.toContain("×");
  });

  it("shows time in a queue as a pause, with nothing to open", () => {
    mount({ steps: [step("sent a message"), step("x:wait", { kind: "wait", text: 'waited 340 ms in "emails"', spans: [] })] });
    expect(row("waited").querySelector("button")).toBeNull();
    expect(row("waited").textContent).toBe('waited 340 ms in "emails"');
  });
});

describe("the journey as a whole", () => {
  it("says whether it still goes on, and how long it took", async () => {
    mount({ state: "live", inFlight: true, steps: [step("a", { startMs: 4500, endMs: 4600 })] });
    expect(head()).toContain("POST /orders");
    expect(head()).toContain("Still running");
    expect(head()).toContain("0.5s");
    // Answered, and nothing is known to be going on.
    await show({ inFlight: false });
    expect(head()).toContain("Still listening");
    expect(head()).toContain("100ms so far");
    await show({ steps: [step("a", { startMs: 4500, endMs: 4600 }), step("b", { startMs: 4700, endMs: null, state: "running" })] });
    expect(head()).toContain("Still running");
    await show({ state: "done", steps: [step("a", { startMs: 4500, endMs: 4600 }), step("b", { startMs: 4700, endMs: 6750 })] });
    expect(head()).toContain("Finished in 2.25s");
    expect(head()).not.toContain("failed");
  });

  it("counts failed steps without calling the request failed", () => {
    mount({ state: "done", steps: [step("a", { state: "error" }), step("b")] });
    expect(head()).toContain("Finished in 12ms");
    expect(head()).toContain("1 step failed");
  });

  it("never says it finished while a message lies unread", () => {
    mount({ state: "done", steps: [step("a"), unread("emails")] });
    expect(head()).not.toContain("Finished");
    expect(head()).toContain("12ms");
    expect(head()).not.toContain("so far");
  });

  it("can be without a step, when all spans so far are another request's work", async () => {
    mount({ state: "live", steps: [] });
    expect(head()).toContain("Still listening");
    expect(host.textContent).toContain("No steps of this request yet.");
    await pass(2000);
    expect(said()).toBe("No steps of this request yet.");
    await show({ inFlight: true });
    expect(head()).toContain("Still running");
    await show({ inFlight: false, steps: [step("a")] });
    await pass(2000);
    expect(rows()).toHaveLength(1);
    expect(host.textContent).not.toContain("No steps");
    await show({ state: "waiting", steps: [], note: "Stopped listening after 2 minutes." });
    expect(head()).toContain("Stopped listening after 2 minutes.");
    expect(host.textContent).toContain("No steps of this request.");
  });

  it("gives the reason it stopped", () => {
    mount({ state: "waiting", note: "Stopped listening after 2 minutes. Nobody was seen picking up a message.", steps: [step("a"), unread("emails")] });
    expect(head()).toContain("Stopped listening after 2 minutes. Nobody was seen picking up a message.");
    expect(head()).not.toContain("Still");
  });
});

describe("an opened step", () => {
  const log = (id: string, ts: number, text: string, stream: "stdout" | "system" = "stdout") => appendLogs([{ id, ts, text, stream }]);

  it("shows its spans, and what its service logged at that time", async () => {
    log("/w/orders", 900, "too early");
    log("/w/orders", 1003, "\u001b[32minserting\u001b[39m order 7");
    log("/w/orders", 1005, "Error: disk is slow");
    log("/w/orders", 1006, "Restarted", "system");
    log("/w/mail", 1004, "someone else's line");
    log("/w/orders", 3000, "too late");
    mount({ steps: [step("saved in postgres", { spans: [span({ spanId: "pg.query:INSERT" }), span({ spanId: "tcp.connect" })] }), step("other")] });
    expect(host.textContent).not.toContain("pg.query:INSERT");
    await press("saved in postgres");
    const opened = row("saved in postgres").textContent;
    expect(opened).toContain("pg.query:INSERT");
    expect(opened).toContain("tcp.connect");
    expect(opened).toContain("inserting order 7");
    expect(opened).toContain("Error: disk is slow");
    for (const other of ["too early", "too late", "Restarted", "someone else's line", "\u001b"]) expect(opened).not.toContain(other);
    // A line that comes in while it's open.
    act(() => log("/w/orders", 1010, "order 7 stored"));
    expect(row("saved in postgres").textContent).toContain("order 7 stored");

    await press("saved in postgres");
    expect(host.textContent).not.toContain("pg.query:INSERT");
  });

  it("says why there are no log lines", async () => {
    mount({ steps: [step("a"), step("b", { service: "billing" })] });
    await press("a");
    expect(row("a").textContent).toContain("Start orders from Auxin to see its log lines here.");
    log("/w/orders", 9000, "much later");
    await press("b");
    expect(row("b").textContent).toContain("No service here is called billing, so its log lines aren't known.");
    await press("a");
    expect(row("a").textContent).toContain("No log lines from orders at this time.");
    // Its log is in the terminal that `auxin run` started it in, so nothing is known about that.
    act(() => useStore.setState({ runtime: { "/w/orders": { status: "running", external: true } } }));
    expect(row("a").textContent).toContain("Its output stays in its own terminal.");
    expect(row("a").textContent).not.toContain("No log lines");
  });

  it("goes by the run that the step was in when its service has run both here and in a terminal", async () => {
    log("/w/orders", 100, "$ npm start", "system");
    log("/w/orders", 1500, "$ npm run dev", "system");
    log("/w/orders", 1500, "Its output stays in its own terminal.", "system");
    // That run is over too.
    useStore.setState({ runtime: { "/w/orders": { status: "stopped" } } });
    mount({ steps: [step("a"), step("b", { startMs: 2000, endMs: 2010 })] });
    await press("a");
    expect(row("a").textContent).toContain("No log lines from orders at this time.");
    await press("b");
    expect(row("b").textContent).toContain("Its output stays in its own terminal.");
  });

  it("keeps a huge step readable", async () => {
    for (let i = 0; i < 250; i++) log("/w/orders", 1001, `line ${i}.`);
    mount({ steps: [step("ran commands in redis", { count: 300, spans: Array.from({ length: 300 }, (_, i) => span({ spanId: `GET ${i}` })) })] });
    await press("ran commands");
    const opened = row("ran commands").textContent;
    expect(opened).toContain("GET 99");
    expect(opened).not.toContain("GET 100");
    expect(opened).toContain("First 100 of 300 spans");
    expect(opened).toContain("line 199.");
    expect(opened).not.toContain("line 200.");
    expect(opened).toContain("First 200 of 250 lines");
  });
});

describe("agents, models and tools", () => {
  const ai = (p: Partial<Span> & { spanId: string }, attributes: Record<string, string>) => span({ ...p, attributes: Object.entries(attributes) });
  const agent = (spanId: string, name: string, p: Partial<Span> = {}) =>
    ai({ spanId, durationMs: 4100, ...p }, { "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": name });
  const chat = (spanId: string, tokens: [string, string] | null, p: Partial<Span> = {}) =>
    ai(
      { spanId, kind: "client", ...p },
      {
        "gen_ai.operation.name": "chat",
        "gen_ai.request.model": "claude-sonnet",
        ...(tokens ? { "gen_ai.usage.input_tokens": tokens[0], "gen_ai.usage.output_tokens": tokens[1] } : {}),
      },
    );
  const run = [
    agent("planner", "planner"),
    chat("first", ["1240", "310"], { parentSpanId: "planner", startMs: 1001, durationMs: 1200 }),
    ai(
      { spanId: "tool", parentSpanId: "planner", startMs: 2210, durationMs: 85 },
      { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "search_orders" },
    ),
    ai(
      { spanId: "query", parentSpanId: "tool", kind: "client", startMs: 2220, durationMs: 6 },
      { "db.system.name": "postgresql", "db.query.text": "SELECT 1" },
    ),
    chat("second", ["2300", "50"], { parentSpanId: "planner", startMs: 2300, durationMs: 1700 }),
  ];
  const texts = () => rows().map((r) => r.querySelector("[title]:not([title=orders])")!.textContent);
  const indents = () => rows().map((r) => parseInt(r.querySelector<HTMLElement>('[style*="padding-left"]')!.style.paddingLeft));

  it("an agent's row has the tokens of its model calls, and each call its own", () => {
    mount({ state: "done", steps: buildJourney(run, [T1]) });
    expect(texts()).toEqual(["planner (agent)", "asked claude-sonnet", "used tool search_orders", "read from postgres (SELECT)", "asked claude-sonnet"]);
    expect(rows()[0].textContent).toContain("3,900 tokens");
    expect(rows()[1].textContent).toContain("1,240 in · 310 out");
    expect(rows()[1].textContent).toContain("1.20s");
    expect(rows()[4].textContent).toContain("2,300 in · 50 out");
    expect(rows()[2].textContent).not.toMatch(/token| in /);
    expect(head()).toContain("Finished in 4.10s · 3,900 tokens");
  });

  it("what a tool did is under the tool, and the tool under its agent", () => {
    mount({ steps: buildJourney(run, [T1]) });
    const [planner, first, tool, query, second] = indents();
    expect(first).toBeGreaterThan(planner);
    expect(tool).toBe(first);
    expect(query).toBeGreaterThan(tool);
    expect(second).toBe(first);
  });

  it("an agent has the calls of the agents it started, but not those beside it", () => {
    const helper = agent("helper", "helper", { parentSpanId: "planner", startMs: 4010, durationMs: 50 });
    const nested = chat("third", ["90", "10"], { parentSpanId: "helper", startMs: 4011 });
    const beside = [agent("critic", "critic", { startMs: 9000 }), chat("fourth", ["5", "2"], { parentSpanId: "critic", startMs: 9001 })];
    mount({ steps: buildJourney([...run, helper, nested, ...beside], [T1]) });
    const tokens = (name: string) => /[\d,]+ tokens/.exec(row(`${name} (agent)`).textContent!)?.[0];
    expect(["planner", "helper", "critic"].map(tokens)).toEqual(["4,000 tokens", "100 tokens", "7 tokens"]);
    expect(head()).toContain("4,007 tokens");
  });

  it("shows no tokens where none were reported, rather than 0", () => {
    mount({ state: "live", steps: buildJourney([agent("a", ""), chat("c", null, { parentSpanId: "a", startMs: 1001 })], [T1]) });
    expect(texts()).toEqual(["agent", "asked claude-sonnet"]);
    expect(host.textContent).not.toMatch(/token|\b0\b/);
  });

  it.each([
    ["GenAI", aiSdk7],
    ["AI SDK 6", aiSdk6],
    ["OpenInference", openinference],
    ["Pydantic AI", pydanticAi],
  ])("no prompt or answer is on screen until it's opened (%s)", async (_, fixture) => {
    const secret = /order 42|warehouse|shipped/;
    const steps = buildJourney(fixture as unknown as Span[], []);
    mount({ steps });
    expect(host.innerHTML).not.toMatch(secret);
    await press("(agent)");
    expect(host.innerHTML).not.toMatch(secret);
    // Its raw span has them too.
    const show = (label: string) =>
      act(() => {
        // Not the step's own button, which can have the same name.
        const [, ...buttons] = rows()[0].querySelectorAll("button");
        buttons.filter((b) => b.textContent?.startsWith(label)).forEach((b) => b.click());
      });
    show(steps[0].spans[0].name);
    expect(host.textContent).toMatch(/gen_ai|openinference|ai\.operationId/);
    expect(host.innerHTML).not.toMatch(secret);
    show("Answer");
    expect(host.textContent).toContain("Order 42 left the warehouse this morning.");
    show("Answer");
    expect(host.innerHTML).not.toMatch(secret);
    show("Hidden text");
    expect(host.textContent).toMatch(secret);
  });

  it("tells a screen reader the tokens of the latest call", async () => {
    mount({ state: "live", steps: buildJourney(run.slice(0, 2), [T1]) });
    await pass(2000);
    expect(said()).toBe("2 steps so far. Latest: orders, asked claude-sonnet (1,240 in · 310 out)");
  });
});

describe("while steps arrive", () => {
  const http = (name: string, value: string): [string, string] => [name, value];
  const call = span({
    spanId: "call",
    kind: "client",
    service: "gateway",
    startMs: 1000,
    durationMs: 50,
    attributes: [http("http.request.method", "GET"), http("server.address", "localhost")],
  });
  const answer = span({
    spanId: "answer",
    parentSpanId: "call",
    kind: "server",
    service: "orders",
    startMs: 1010,
    durationMs: 30,
    attributes: [http("http.request.method", "GET"), http("http.route", "/orders")],
  });
  const outer = span({
    spanId: "outer",
    kind: "server",
    service: "gateway",
    startMs: 990,
    durationMs: 90,
    attributes: [http("http.request.method", "POST"), http("http.route", "/buy")],
  });
  const redis = (n: number) =>
    span({
      spanId: `r${n}`,
      parentSpanId: "outer",
      kind: "client",
      service: "gateway",
      startMs: 1050 + n,
      durationMs: 0.5,
      attributes: [http("db.system.name", "redis"), http("db.query.text", `GET k${n}`)],
    });

  it("keeps an opened step open, and its row, when a late span takes it over", async () => {
    mount({ state: "live", steps: buildJourney([call], [T1]) });
    await press("called localhost");
    const button = row("called localhost").querySelector("button");
    await show({ steps: buildJourney([call, answer], [T1]) });
    expect(rows()).toHaveLength(1);
    expect(isOpen("received GET /orders")).toBe(true);
    // The same button, so the focus stays too.
    expect(row("received GET /orders").querySelector("button")).toBe(button);
    expect(document.activeElement).toBe(button);
    await show({ steps: buildJourney([outer, call, answer], [T1]) });
    expect(rows().map((r) => r.querySelector("button")!.getAttribute("aria-expanded"))).toEqual(["false", "true"]);
  });

  it("keeps an opened command open when it's folded into a run of them", async () => {
    mount({ state: "live", steps: buildJourney([outer, redis(0), redis(1), redis(2)], [T1]) });
    await press("read k2 from redis");
    await show({ steps: buildJourney([outer, ...[0, 1, 2, 3, 4, 5].map(redis)], [T1]) });
    expect(isOpen("ran commands in redis")).toBe(true);
    expect(rows()).toHaveLength(2);
  });

  it("leaves the row under the pointer where it is, and says what came in above", async () => {
    mount({ state: "live", steps: [step("b"), step("c")] });
    await point(row("c"));
    const before = topOf(row("c"));
    await show({ steps: [step("a"), step("b"), step("c")] });
    expect(topOf(row("c"))).toBe(before);
    expect(host.textContent).toContain("1 new step above");
    await show({ steps: [step("0"), step("a"), step("b"), step("c"), step("d")] });
    expect(topOf(row("c"))).toBe(before);
    expect(host.textContent).toContain("2 new steps above");

    act(() => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("above"))!.click());
    expect(pane().scrollTop).toBe(0);
    scrollTo(0);
    expect(host.textContent).not.toContain("above");
  });

  it("leaves an opened row where it is when the pointer is elsewhere", async () => {
    mount({ state: "live", steps: [step("b"), step("c")] });
    await press("c");
    act(() => (document.activeElement as HTMLElement).blur());
    const before = topOf(row("c"));
    await show({ steps: [step("a"), step("b"), step("c")] });
    expect(topOf(row("c"))).toBe(before);
  });

  describe.each([25, 300])("when %i steps come in above at once", (n) => {
    const above = Array.from({ length: n }, (_, i) => step(`new ${i}.`));
    const old = ["b", "c", "d"].map((id) => step(id));
    const ways: [string, () => Promise<void> | void][] = [
      ["under the pointer", () => point(row("c"))],
      ["with the focus", () => press("c")],
      [
        "that is open",
        async () => {
          await press("c");
          act(() => (document.activeElement as HTMLElement).blur());
        },
      ],
    ];
    it.each(ways)("leaves the row %s where it is", async (_, choose) => {
      mount({ state: "live", steps: old });
      await choose();
      const button = row("c").querySelector("button")!;
      const focused = document.activeElement;
      const before = topOf(row("c"));
      await show({ steps: [...above, ...old] });
      expect(button.isConnected).toBe(true);
      expect(document.activeElement).toBe(focused);
      expect(topOf(row("c"))).toBe(before);
      expect(host.textContent).toContain(`${n} new steps above`);
      expect(rows().length).toBeLessThan(60);
    });
  });

  it("leaves the row that was scrolled to where it is, though the pointer never moved", async () => {
    const old = Array.from({ length: 40 }, (_, i) => step(`old ${i}.`));
    mount({ state: "live", steps: old });
    act(() => {
      under = row("old 6.");
      pane().dispatchEvent(new WheelEvent("wheel", { bubbles: true, clientX: 5, clientY: 5 }));
    });
    scrollTo(100);
    const before = topOf(row("old 6."));
    await show({ steps: [step("new"), ...old] });
    expect(topOf(row("old 6."))).toBe(before);
    expect(host.textContent).toContain("1 new step above");
  });

  it("leaves a row that was open when the journey appeared where it is", async () => {
    mount({ state: "live", steps: [step("b"), step("c")], open: `${T1}:c` });
    const before = topOf(row("c"));
    await show({ steps: [step("a"), step("b"), step("c")] });
    expect(topOf(row("c"))).toBe(before);
  });

  it("isn't moved by an opened row further down, out of view", async () => {
    const old = Array.from({ length: 40 }, (_, i) => step(`old ${i}.`));
    mount({ state: "live", steps: old });
    await press("old 13.");
    act(() => (document.activeElement as HTMLElement).blur());
    await show({ steps: [old[0], step("new"), ...old.slice(1)] });
    expect(pane().scrollTop).toBe(0);
    expect(row("new")).toBeDefined();
  });

  it("counts a step that is only out of view by a rounded height", async () => {
    mount({ state: "live", steps: [step("a"), step("c"), step("d")], open: `${T1}:a` });
    // Past the opened row, which the list takes for half a pixel higher than it is.
    scrollTo(200.5);
    await point(row("c"));
    await show({ steps: [step("a"), step("b"), step("c"), step("d")] });
    expect(host.textContent).toContain("1 new step above");
  });

  it("leaves the row where it is when a longer text makes the header wrap", async () => {
    mount({ state: "live", steps: [step("a", { startMs: 4000, endMs: null, state: "running" }), step("b")] });
    await point(row("b"));
    const before = topOf(row("b"));
    HEAD = 50;
    // Only the running time changes.
    await pass(100);
    expect(topOf(row("b"))).toBe(before);
  });

  describe("when the header gets higher", () => {
    const note = "Stopped listening after 2 minutes.";
    const wrap = async () => {
      HEAD = 75;
      await show({ state: "waiting", note });
    };
    const steps = Array.from({ length: 20 }, (_, i) => step(`s${i}.`));
    const ways: [string, (text: string) => Promise<void> | void][] = [
      ["under the pointer", (text) => point(row(text).querySelector("button"))],
      ["with the focus", (text) => act(() => row(text).querySelector("button")!.focus())],
      [
        "that is open",
        async (text) => {
          await press(text);
          act(() => (document.activeElement as HTMLElement).blur());
        },
      ],
    ];

    it.each(ways)("the row %s doesn't end up behind it", async (_, choose) => {
      mount({ state: "live", steps });
      await choose("s1.");
      expect(topOf(row("s1."))).toBe(60);
      await wrap();
      expect(topOf(row("s1."))).toBe(75);
    });

    it.each(ways)("no more of the row %s is cut off than before", async (_, choose) => {
      mount({ state: "live", steps });
      await choose("s2.");
      scrollTo(66);
      expect(topOf(row("s2."))).toBe(HEAD - 10);
      await wrap();
      expect(topOf(row("s2."))).toBe(HEAD - 10);
    });

    it("a border above it makes no difference", async () => {
      BORDER = 10;
      mount({ state: "live", steps });
      await point(row("s0.").querySelector("button"));
      await wrap();
      expect(topOf(row("s0."))).toBe(75);
    });

    it("leaves no space below that isn't needed", async () => {
      mount({ state: "live", steps: steps.slice(0, 2) });
      await point(row("s0."));
      await wrap();
      expect(topOf(row("s0."))).toBe(75);
      expect(pane().scrollTop).toBe(0);
      expect((pane().firstElementChild as HTMLElement).style.minHeight).toBe("");
    });

    it("what's being read of a long step stays where it is", async () => {
      mount({ state: "live", steps });
      await press("s0.");
      scrollTo(100);
      await point(row("s0.").querySelector("button")!.nextElementSibling);
      const before = topOf(row("s0."));
      await wrap();
      expect(topOf(row("s0."))).toBe(before);
    });

    it("what's below the journey stays where it is", async () => {
      mount({ state: "live", steps });
      const span = document.createElement("button");
      const topOfSpan = () => HEAD + steps.length * 28 - pane().scrollTop;
      span.getBoundingClientRect = () => ({ top: topOfSpan(), bottom: topOfSpan() + 24, height: 24 }) as DOMRect;
      pane().firstElementChild!.append(span);
      scrollTo(steps.length * 28 - 10);
      await point(span);
      const before = topOfSpan();
      await wrap();
      expect(topOfSpan()).toBe(before);
    });

    it("a row that has the focus but is out of view changes nothing", async () => {
      mount({ state: "live", steps });
      act(() => row("s0.").querySelector("button")!.focus());
      scrollTo(100);
      const before = topOf(row("s8."));
      await wrap();
      expect(topOf(row("s8."))).toBe(before);
    });
  });

  it("isn't moved when the page around it scrolls", async () => {
    PAGE = 138;
    const steps = [step("a", { startMs: 4000, endMs: null, state: "running" }), step("b")];
    mount({ state: "live", steps });
    await press("a");
    act(() => (document.activeElement as HTMLElement).blur());
    PAGE = 0;
    // The running time in the header is a change too.
    await pass(100);
    expect(pane().scrollTop).toBe(0);
    expect((pane().firstElementChild as HTMLElement).style.minHeight).toBe("");
    PAGE = -50;
    await show({ steps: [step("0", { startMs: 3000 }), ...steps] });
    expect(pane().scrollTop).toBe(28);
    expect(topOf(row("a"))).toBe(HEAD);
  });

  it("moves nothing for someone who only watches", async () => {
    mount({ state: "live", steps: [step("b")] });
    await point(row("b"));
    await point(null);
    await show({ steps: [step("a"), step("b")] });
    expect(pane().scrollTop).toBe(0);
    expect(host.textContent).not.toContain("above");
  });

  it("tells a screen reader now and then, not at every step", async () => {
    mount({ state: "live", steps: [step("a")] });
    expect(host.querySelector('[role="status"]')!.getAttribute("aria-live")).toBe("polite");
    expect(said()).toBe("");
    await pass(1000);
    await show({ steps: [step("a"), step("b", { startMs: 1100 })] });
    expect(said()).toBe("");
    await pass(1000);
    expect(said()).toBe("2 steps so far. Latest: orders, b");
    await show({ steps: [step("a"), step("b", { startMs: 1100 }), step("c", { startMs: 1200, endMs: 1300, state: "error", error: "timeout" })] });
    expect(said()).toBe("2 steps so far. Latest: orders, b");
    await pass(2000);
    expect(said()).toBe("3 steps so far. Latest: orders, c, failed: timeout");
    await show({ steps: [step("a"), { ...unread("emails"), startMs: 1400 }] });
    await pass(2000);
    expect(said()).toBe('2 steps so far. Latest: "emails": nobody seen picking it up yet');
    await show({ state: "done", steps: [step("a"), step("b"), step("c", { startMs: 1200, endMs: 1300, state: "error" })] });
    await pass(2000);
    expect(said()).toBe("Finished in 300ms, 3 steps, 1 step failed");
  });

  it("says nothing about a journey that was already over", async () => {
    mount({ state: "done", steps: [step("a")] });
    await pass(5000);
    expect(host.querySelector('[role="status"]')).toBeNull();
  });
});

describe("a long journey", () => {
  const many = Array.from({ length: 500 }, (_, i) => step(`step ${i}.`));

  it("keeps the focus when its row is scrolled out of view", async () => {
    mount({ steps: many });
    const button = row("step 2.").querySelector("button")!;
    act(() => button.focus());
    scrollTo(300 * 28);
    expect(document.activeElement).toBe(button);
    expect(rows().length).toBeLessThan(60);
    // The rows in view are where they were without it.
    expect(topOf(row("step 300.")) - topOf(row("step 299."))).toBe(28);
    expect(topOf(row("step 300."))).toBe(HEAD + 300 * 28 - pane().scrollTop);
  });

  it.each([
    ["", true],
    [" in a window in the background", false],
  ])("gives the focus back to an opened step far down%s", async (_, active) => {
    const open = `${T1}:step 300.`;
    // A browser scrolls all there is to what gets the focus, and tells about the focus only in the active window.
    const focus = HTMLElement.prototype.focus;
    const silence = (e: Event) => active || e.stopImmediatePropagation();
    window.addEventListener("focusin", silence, true);
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, options) {
      focus.call(this);
      if (options?.preventScroll) return;
      pane().scrollTop += Math.max(0, topOf(this.closest('[role="listitem"]')!) + 28 - PANE);
      PAGE = 0;
    });
    PAGE = -700;
    const focusRef = { current: `${T1}:step 300.` };
    mount({ steps: many, open, focusRef });
    const button = row("step 300.").querySelector("button");
    expect(document.activeElement).toBe(button);
    // Drawn again before the browser has told about the scrolling.
    act(() => update({ inFlight: true }));
    expect(document.activeElement).toBe(button);
    expect(topOf(row("step 300."))).toBeLessThan(PANE);
    expect(topOf(row("step 300."))).toBeGreaterThanOrEqual(HEAD);
    // The page may have been scrolled to another request meanwhile.
    expect(PAGE).toBe(-700);
    expect(focusRef.current).toBeNull();
    scrollTo(pane().scrollTop);
    expect(document.activeElement).toBe(button);
    expect(rows().length).toBeLessThan(60);
    window.removeEventListener("focusin", silence, true);
  });

  it("goes to an opened step far down, which needn't have the focus", async () => {
    mount({ steps: many, open: `${T1}:step 300.` });
    scrollTo(pane().scrollTop);
    expect(topOf(row("step 300."))).toBe(HEAD);
    expect(document.activeElement).toBe(document.body);
    // Only once: from there on it's the reader who scrolls.
    scrollTo(0);
    await show({ inFlight: true });
    expect(pane().scrollTop).toBe(0);
    expect(row("step 300.")).toBeUndefined();
  });

  it("goes there too when it was a step of an earlier request that had the focus", () => {
    const focusRef = { current: `${"b".repeat(32)}:step 2.` };
    mount({ steps: many, open: `${T1}:step 300.`, focusRef });
    scrollTo(pane().scrollTop);
    expect(topOf(row("step 300."))).toBe(HEAD);
    // It never had the focus, and the next journey isn't to look for the old one either.
    expect(document.activeElement).toBe(document.body);
    expect(focusRef.current).toBeNull();
  });

  it("stays at the top when the opened step is in view, though not all of it", () => {
    mount({ steps: many, open: `${T1}:step 6.` });
    expect(topOf(row("step 6.")) + heightOf(row("step 6."))).toBeGreaterThan(PANE);
    expect(pane().scrollTop).toBe(0);
  });

  it("scrolls to a row above it to below the header, however high that is", () => {
    let resized = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private changed: () => void) {}
        observe(el: Element) {
          if (el.tagName === "HEADER") resized = this.changed;
        }
        unobserve() {}
        disconnect() {}
      },
    );
    mount({ steps: many });
    const margin = () => {
      resized();
      return host.querySelector<HTMLElement>('[role="list"]')!.style.getPropertyValue("--header");
    };
    expect(margin()).toBe("32px");
    HEAD = 74.6;
    expect(margin()).toBe("75px");
    vi.unstubAllGlobals();
  });

  it("only draws the rows in view", async () => {
    mount({ steps: many });
    expect(rows().length).toBeGreaterThan(PANE / 28 - 1);
    expect(rows().length).toBeLessThan(60);
    expect(rows()[0].getAttribute("aria-setsize")).toBe("500");
    expect(row("step 0.").getAttribute("aria-posinset")).toBe("1");
    expect(row("step 499.")).toBeUndefined();

    scrollTo(500 * 28 - PANE);
    expect(row("step 499.").getAttribute("aria-posinset")).toBe("500");
    expect(row("step 0.")).toBeUndefined();
    // Reading on to the end isn't the same as steps coming in behind your back.
    expect(host.textContent).not.toContain("above");
  });
});
