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
    text: "nobody has picked it up yet",
    target: { kind: "queue", tech: "sqs", label: queue },
    state: "running",
    endMs: null,
    spans: [],
  });

/* happy-dom has no layout, so rows get the heights they have on screen, one under the other. */
const PANE = 340;
const HEAD = 32;
const heightOf = (row: Element) => (row.querySelector('[aria-expanded="true"]') ? 200 : row.textContent?.includes("Failed") ? 46 : 28);
const topOf = (row: HTMLElement) => {
  let top = HEAD + parseFloat(row.parentElement!.style.paddingTop || "0");
  for (let el = row.previousElementSibling; el; el = el.previousElementSibling) top += heightOf(el);
  return top - pane().scrollTop;
};
let under: Element | null = null;
beforeEach(() => {
  vi.useFakeTimers({ now: 5000 });
  under = null;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.getAttribute("role") === "listitem" ? heightOf(this) : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.id === "pane" ? PANE : 0;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const row = this.closest<HTMLElement>('[role="listitem"]');
    return { top: row ? topOf(row) : 0 } as DOMRect;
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
    expect(row("nobody").textContent).toContain('"emails": nobody has picked it up yet');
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

  it("gives the reason it stopped", () => {
    mount({ state: "waiting", note: "Stopped listening after 2 minutes. Nobody has picked up a message.", steps: [step("a"), unread("emails")] });
    expect(head()).toContain("Stopped listening after 2 minutes. Nobody has picked up a message.");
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
    expect(row("a").textContent).toContain("orders logged nothing at this time.");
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
    expect(said()).toBe('2 steps so far. Latest: "emails": nobody has picked it up yet');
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
