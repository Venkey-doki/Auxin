// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({ api: { saveConfig: vi.fn(async () => undefined) } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { Span } from "../lib/api";
import { useStore } from "../state/store";
import { blankStep, newFlow, parseEnv, type FlowDoc } from "./model";
import type { StepOutcome } from "./runner";
import { StepDetail } from "./StepDetail";
import { rk, useFlows } from "./store";
import type { TraceResult } from "./trace";

const step = { ...blankStep(1), id: "a", name: "Create user", method: "POST", url: "http://localhost:4000/users" };
const doc: FlowDoc = { ...newFlow("flows/f.flow.json", "F"), steps: [step] };

const span = (p: Partial<Span> & { spanId: string }): Span => ({
  traceId: "a".repeat(32),
  parentSpanId: null,
  name: p.spanId,
  kind: "server",
  service: "gw",
  startMs: 1,
  durationMs: 10,
  status: "unset",
  statusMessage: null,
  attributes: [],
  links: [],
  ...p,
});
const trace: TraceResult = { lines: [], nearby: [], hops: [], matchedBy: [], unavailable: [], traffic: [] };
const res = {
  status: 201,
  statusText: "Created",
  headers: [],
  contentType: "application/json",
  bodyText: "{}",
  bodyBase64: null,
  size: 2,
  truncated: false,
  fullBodyPath: null,
  firstByteMs: 5,
  totalMs: 12,
};
const outcome = (p: Partial<StepOutcome>): StepOutcome => ({
  state: "passed",
  reqId: "r1",
  sentAt: 0,
  method: "POST",
  url: step.url,
  headers: [],
  checks: [],
  extracted: [],
  traceId: "a".repeat(32),
  ...p,
});

let root: Root;
let host: HTMLElement;
const show = (p: Partial<StepOutcome>) => act(() => useFlows.setState({ responses: { [rk(doc.path, "a")]: outcome(p) } }));
const text = () => host.textContent ?? "";

function mount(p: Partial<StepOutcome>) {
  useStore.setState({
    config: { version: 1, activeWorkspaceId: "w", workspaces: [{ id: "w", root: "/w", name: "w", overrides: {}, manual: [], hidden: [], groups: [] }] },
    detected: [],
    runtime: {},
  });
  useFlows.setState({
    root: "/w",
    loaded: true,
    flows: { [doc.path]: doc },
    envs: { local: parseEnv("local") },
    runs: {},
    extracted: {},
    invalid: {},
    broken: {},
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  show(p);
  act(() => root.render(<StepDetail doc={doc} step={step} locked={false} onRemove={() => undefined} />));
}
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("a response whose trace is still being collected", () => {
  it("shows what is known at once, and says that it's still listening", () => {
    mount({ res, tracing: true, journeyState: "live", spans: [span({ spanId: "POST /users" })] });
    expect(text()).toContain("201 Created");
    expect(text()).toContain("Still listening");
    expect(text()).toContain("POST /users");
    expect(text()).toContain("1 from OpenTelemetry");
    expect(text()).toContain("Collecting log lines");

    // Log lines are in; spans may still come.
    show({ res, tracing: false, trace, journeyState: "live", spans: [span({ spanId: "POST /users" }), span({ spanId: "INSERT users", kind: "client" })] });
    expect(text()).toContain("Still listening");
    expect(text()).toContain("INSERT users");
    expect(text()).toContain("No log lines matched this request.");
    expect(text()).not.toContain("Collecting log lines");

    show({ res, tracing: false, trace, journeyState: "done", spans: [span({ spanId: "POST /users" })] });
    expect(text()).not.toContain("Still listening");
    expect(text()).not.toContain("Stopped listening");
  });

  it("says why it stopped when the work wasn't seen to end", () => {
    const sent = span({ spanId: "emails", kind: "producer" });
    mount({ res, tracing: false, trace, journeyState: "waiting", spans: [sent] });
    expect(text()).toContain("Stopped listening after 2 minutes. Nobody has picked up a message this request sent.");
    show({ res, tracing: false, trace, journeyState: "waiting", spans: [span({ spanId: "tick" })] });
    expect(text()).toContain("Stopped listening after 2 minutes. Spans were still arriving.");
    show({ res, tracing: false, trace, journeyState: "waiting", spans: [sent, span({ spanId: "job", inProgress: true, durationMs: 0 })] });
    expect(text()).toContain("Stopped listening after 2 minutes. Something was still running.");
    // Another request's message, which this one's trace only links back to.
    show({ res, tracing: false, trace, journeyState: "waiting", spans: [span({ spanId: "tick" }), { ...sent, traceId: "b".repeat(32) }] });
    expect(text()).toContain("Stopped listening after 2 minutes. Spans were still arriving.");
    show({ res, tracing: false, trace, journeyState: "stopped", spans: [sent] });
    expect(text()).toContain("Stopped listening early, so later spans may be missing.");
  });

  it("says which spans are still running instead of how long they took", () => {
    const open = span({ spanId: "send emails", startMs: 5, durationMs: 0, inProgress: true });
    mount({ res, tracing: false, trace, journeyState: "live", spans: [span({ spanId: "POST /users" }), open] });
    const row = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.startsWith(name))!;
    expect(row("send emails").textContent).toMatch(/running$/);
    expect(row("POST /users").textContent).toMatch(/10ms$/);
    // Its bar goes on to the right edge.
    const bar = row("send emails").querySelector<HTMLElement>("[style*=width]")!;
    expect(parseFloat(bar.style.left) + parseFloat(bar.style.width)).toBeCloseTo(100);
  });

  it("doesn't claim to be collecting when the log lines were skipped", () => {
    mount({ res, tracing: false, journeyState: "stopped" });
    act(() => [...host.querySelectorAll("button")].find((b) => b.textContent === "Trace")!.click());
    expect(text()).toContain("Log lines weren't collected for this request.");
    expect(text()).not.toContain("Collecting");
  });
});

describe("a request without a response", () => {
  it("shows the spans of a slow request while it waits", () => {
    mount({ state: "sending", journeyState: "live" });
    expect(text()).toContain("POST http://localhost:4000/users");
    expect(text()).not.toContain("OpenTelemetry");
    show({ state: "sending", journeyState: "live", spans: [span({ spanId: "SELECT accounts" })] });
    expect(text()).toContain("SELECT accounts");
    expect([...host.querySelectorAll("button")].some((b) => b.textContent?.includes("Cancel"))).toBe(true);
  });

  it("shows how far one that failed got", () => {
    mount({ state: "error", error: "Request to localhost:4000 timed out", journeyState: "live", spans: [span({ spanId: "SELECT accounts" })] });
    expect(text()).toContain("timed out");
    expect(text()).toContain("SELECT accounts");
    expect(text()).toContain("Still listening");
    show({ state: "cancelled", error: "Cancelled.", journeyState: "live", spans: [span({ spanId: "SELECT accounts" })] });
    expect(text()).toContain("Cancelled.");
    expect(text()).toContain("Still listening");
  });

  it("says why listening ended, also for one that failed or was cancelled", () => {
    const sent = span({ spanId: "emails", kind: "producer" });
    mount({ state: "error", error: "Request to localhost:4000 timed out", journeyState: "waiting", spans: [sent] });
    expect(text()).toContain("timed out");
    expect(text()).toContain("Stopped listening after 2 minutes. Nobody has picked up a message this request sent.");
    show({ state: "cancelled", error: "Cancelled.", journeyState: "stopped", spans: [sent] });
    expect(text()).toContain("Stopped listening early, so later spans may be missing.");
    show({ state: "error", error: "timed out", journeyState: "done", spans: [sent] });
    expect(text()).not.toContain("listening");
  });
});
