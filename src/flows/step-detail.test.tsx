// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

vi.mock("../lib/api", () => ({ api: { saveConfig: vi.fn(async () => undefined), filePreview: vi.fn(async () => ["{}", 2]) } }));
const picked = vi.hoisted(() => ({ file: "" }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => picked.file) }));
/** The computer the app runs on. */
const computer = vi.hoisted(() => ({ isWindows: false }));
vi.mock("../lib/util", async (original) => ({
  ...(await original<typeof import("../lib/util")>()),
  get isWindows() {
    return computer.isWindows;
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { Span } from "../lib/api";
import { parseCurl } from "../lib/curl";
import { useStore } from "../state/store";
import { blankStep, newFlow, parseEnv, type FlowDoc, type FlowStep } from "./model";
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

/** happy-dom has no layout; the journey only draws rows that fit the pane. */
beforeEach(() => void vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(340));

let root: Root;
let host: HTMLElement;
const show = (p: Partial<StepOutcome>) => act(() => useFlows.setState({ responses: { [rk(doc.path, "a")]: outcome(p) } }));
const text = () => host.textContent ?? "";
const tab = (name: string) => act(() => [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) => b.textContent?.startsWith(name))!.click());

function mount(p: Partial<StepOutcome>, flow: FlowDoc = doc) {
  useStore.setState({
    config: { version: 1, activeWorkspaceId: "w", workspaces: [{ id: "w", root: "/w", name: "w", overrides: {}, manual: [], hidden: [], groups: [] }] },
    detected: [],
    runtime: {},
  });
  useFlows.setState({
    root: "/w",
    loaded: true,
    flows: { [doc.path]: flow },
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
  act(() => root.render(<StepDetail doc={flow} step={step} locked={false} onRemove={() => undefined} />));
}
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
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
    expect(text()).toContain("Stopped listening after 2 minutes. Nobody was seen picking up a message this request sent.");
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
    expect(text()).toContain("Stopped listening after 2 minutes. Nobody was seen picking up a message this request sent.");
    show({ state: "cancelled", error: "Cancelled.", journeyState: "stopped", spans: [sent] });
    expect(text()).toContain("Stopped listening early, so later spans may be missing.");
    show({ state: "error", error: "timed out", journeyState: "done", spans: [sent] });
    expect(text()).not.toContain("listening");
  });
});

describe("the Trace tab", () => {
  const http = (method: string, route: string): Span["attributes"] => [
    ["http.request.method", method],
    ["http.route", route],
  ];
  const received = span({ spanId: "in", name: "POST", attributes: http("POST", "/users") });
  const line = { ts: 3, service: "/w/gw", alias: "gw", text: "created user", tier: 1 as const };
  const hop = { service: "/w/gw", alias: "gw", ms: 12, ok: true, approx: false };

  it("tells the journey first, then all spans, then the log lines", () => {
    mount({ res, tracing: false, journeyState: "done", spans: [received], trace: { ...trace, lines: [line], hops: [hop] } });
    const [journey, spans, logs, created] = ["received POST /users", "All spans", "Log lines", "created user"].map((t) => text().indexOf(t));
    expect(journey).toBeGreaterThan(0);
    expect(spans).toBeGreaterThan(journey);
    expect(logs).toBeGreaterThan(spans);
    expect(created).toBeGreaterThan(logs);
    expect(host.querySelector('[aria-label="Journey"] header')!.textContent).toContain("POST /usersFinished in 10ms");
  });

  it("says once that it's still listening, on every tab", () => {
    const times = () => text().split("Still listening").length - 1;
    mount({ res, tracing: false, trace, journeyState: "live", spans: [received] });
    expect(times()).toBe(1);
    tab("Response");
    expect(times()).toBe(1);
  });

  it("only shows what this request did", () => {
    const other = span({ spanId: "x", traceId: "c".repeat(32), attributes: http("GET", "/other") });
    mount({ res, tracing: false, trace, journeyState: "done", spans: [other, received], traceId: "A".repeat(32) });
    // The request's own trace comes first, whatever the case of its id.
    expect(text().indexOf("received POST /users")).toBeLessThan(text().indexOf("received GET /other"));
  });

  it("keeps an opened step open while the response and then the log lines come in", () => {
    const button = () => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("read from postgres"))!;
    const query = span({
      spanId: "q",
      kind: "client",
      attributes: [
        ["db.system.name", "postgresql"],
        ["db.query.text", "SELECT * FROM users"],
      ],
    });
    mount({ state: "sending", journeyState: "live", spans: [query] });
    act(() => button().click());
    for (const p of [
      { res, tracing: true },
      { res, tracing: false, trace },
    ]) {
      show({ ...p, journeyState: "live", spans: [received, query] });
      expect(button().getAttribute("aria-expanded")).toBe("true");
    }
  });

  it("still shows the spans when none of them is this request's own work yet", () => {
    const B = "b".repeat(32);
    const reads = (spanId: string, queue: string, p: Partial<Span>) =>
      span({
        spanId,
        traceId: B,
        kind: "consumer",
        attributes: [
          ["messaging.system", "rabbitmq"],
          ["messaging.destination.name", queue],
        ],
        ...p,
      });
    // While it works on another request's message, a worker reads this one's.
    const spans = [
      reads("imports process", "imports", { durationMs: 100, links: [{ traceId: "c".repeat(32), spanId: "x" }] }),
      reads("invoices process", "invoices", { parentSpanId: "imports process", startMs: 5, links: [{ traceId: "a".repeat(32), spanId: "in" }] }),
    ];
    mount({ res, tracing: false, trace, journeyState: "live", spans });
    expect(text()).toContain("No steps of this request yet.");
    expect(text()).toContain("invoices process");
    show({ res, tracing: false, trace, journeyState: "live", spans: [...spans, received] });
    expect(text()).toContain("received POST /users");
    expect(text()).not.toContain("No steps");
  });

  it("starts over when the request is sent again", () => {
    mount({ res, tracing: false, trace, journeyState: "done", spans: [received] });
    const button = () => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("received POST"))!;
    act(() => button().click());
    expect(button().getAttribute("aria-expanded")).toBe("true");
    show({ reqId: "r2", res, tracing: false, trace, journeyState: "done", spans: [received] });
    expect(button().getAttribute("aria-expanded")).toBe("false");
  });

  it("without spans, shows the log lines and how to see the steps", () => {
    const logs = { ...trace, lines: [line], hops: [hop] };
    const turnOn = "start a service that uses OpenTelemetry from Auxin, with “Send OpenTelemetry traces to Auxin” on";
    mount({ res, tracing: false, trace: logs });
    expect(text()).toContain("created user");
    expect(text()).toContain(turnOn);
    expect(host.querySelector('[aria-label="Journey"]')).toBeNull();
    expect(text()).not.toContain("All spans");

    show({ res, tracing: false, trace: logs, journeyState: "live" });
    expect(text()).toContain("Still listening");
    expect(text()).not.toContain(turnOn);

    show({ res, tracing: false, trace: logs, journeyState: "done" });
    expect(text()).toContain("A running service is set to send its steps, but none came for this request.");

    act(() => useStore.setState({ otel: { port: null, fallback: false, error: "Ports 4318 and 4319 are taken.", spans: 0 } }));
    show({ res, tracing: false, trace: logs });
    expect(text()).toContain("Auxin can't show each step here: Ports 4318 and 4319 are taken.");
    act(() => useStore.setState({ otel: null }));
  });

  it("without trace headers, says where to turn them on", () => {
    mount({ res, tracing: false, trace }, { ...doc, injectHeaders: false });
    expect(text()).toContain("set trace.injectHeaders to true in flows/f.flow.json");
  });
});

describe("the focus, when the response comes and the journey moves to the Trace tab", () => {
  const query = (n: number) =>
    span({
      spanId: `q${n}`,
      kind: "client",
      startMs: n,
      attributes: [
        ["db.system.name", "postgresql"],
        ["db.query.text", `INSERT INTO t${n} VALUES (1)`],
      ],
    });
  const queries = Array.from({ length: 60 }, (_, n) => query(n));
  const row = (n: number) => [...host.querySelectorAll<HTMLElement>('[role="listitem"] > button')].find((b) => b.textContent?.includes(`INSERT t${n})`))!;
  beforeEach(() => {
    // Not the height the list expects, so it draws the rows again as soon as it has measured them.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(30);
    // Everything is in view, as a browser scrolls to what gets the focus.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 340 } as DOMRect);
  });

  it.each([2, 55])("stays on its step (number %i)", (n) => {
    mount({ state: "sending", journeyState: "live", spans: queries });
    const pane = host.querySelector('[aria-label="Journey"]')!.parentElement!.parentElement!;
    act(() => {
      pane.scrollTop = (n - 2) * 30;
      pane.dispatchEvent(new Event("scroll"));
    });
    act(() => row(n).focus());
    show({ res, tracing: true, journeyState: "live", spans: queries });
    expect(row(n)).toBeDefined();
    expect(document.activeElement).toBe(row(n));
  });

  it.each([2, 55])("stays on its step (number %i) when the Trace tab was open before", (n) => {
    mount({ reqId: "r0", res, tracing: true, journeyState: "live", spans: queries });
    show({ state: "sending", journeyState: "live", spans: queries });
    const pane = host.querySelector('[aria-label="Journey"]')!.parentElement!.parentElement!;
    act(() => {
      pane.scrollTop = (n - 2) * 30;
      pane.dispatchEvent(new Event("scroll"));
    });
    act(() => row(n).focus());
    show({ res, tracing: true, journeyState: "live", spans: queries });
    expect(row(n)).toBeDefined();
    expect(document.activeElement).toBe(row(n));
  });

  it("stays on its step when a late span takes that over", () => {
    const http: Span["attributes"] = [
      ["http.request.method", "GET"],
      ["http.route", "/orders"],
    ];
    const call = span({ spanId: "call", kind: "client", service: "gw", durationMs: 50, attributes: http });
    const answer = span({ spanId: "answer", parentSpanId: "call", service: "orders", startMs: 5, attributes: http });
    const button = () => host.querySelector<HTMLElement>('[role="listitem"] > button')!;
    mount({ state: "sending", journeyState: "live", spans: [call] });
    act(() => button().focus());
    show({ res, tracing: true, journeyState: "live", spans: [call, answer] });
    expect(button().textContent).toContain("received GET /orders");
    expect(document.activeElement).toBe(button());
  });

  it("isn't taken from what the user went on to", () => {
    mount({ state: "sending", journeyState: "live", spans: queries });
    act(() => row(2).focus());
    show({ res, tracing: false, journeyState: "live", spans: queries });
    const traceTab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) => b.textContent?.startsWith("Trace"))!;
    act(() => {
      traceTab.focus();
      traceTab.click();
    });
    expect(row(2)).toBeDefined();
    expect(document.activeElement).toBe(traceTab);
    // Nor later on.
    act(() => traceTab.blur());
    show({ res, tracing: false, trace, journeyState: "live", spans: [...queries, query(60)] });
    expect(document.activeElement).toBe(document.body);
  });
});

describe("the journey of a request without a response", () => {
  it("is still running while the request waits", () => {
    mount({ state: "sending", journeyState: "live", spans: [span({ spanId: "SELECT accounts" })] });
    expect(host.querySelector('[aria-label="Journey"]')!.textContent).toContain("Still running");
    show({ state: "error", error: "timed out", journeyState: "live", spans: [span({ spanId: "SELECT accounts" })] });
    expect(host.querySelector('[aria-label="Journey"]')!.textContent).toContain("Still listening");
  });
});

describe("the curl command", () => {
  const command = (
    body: Partial<FlowStep["body"]>,
    headers: FlowStep["headers"] = [],
    { url = step.url, extracted = {} }: { url?: string; extracted?: Record<string, string> } = {},
  ) => {
    const sent: FlowStep = { ...step, url, headers, body: { kind: "none", text: "", form: [], file: "", ...body } };
    mount({ res }, { ...doc, steps: [sent] });
    useFlows.setState({
      envs: { local: { ...parseEnv("local"), vars: { plan: "pro" }, secrets: { pin: "1234" } } },
      extracted: { [doc.path]: extracted },
    });
    act(() => root.render(<StepDetail doc={doc} step={sent} locked={false} onRemove={() => undefined} />));
    tab("curl");
    return host.querySelector("pre")!.textContent;
  };

  it("sends what Auxin sends, with its content type", () => {
    const json = command({ kind: "json", text: '{"plan":"{{plan}}","pin":"{{pin}}"}' });
    expect(json).toContain("-H 'Content-Type: application/json'");
    expect(json).toContain(`--data-raw '{"plan":"pro","pin":"{{pin}}"}'`);
  });

  it("keeps the content type you chose", () => {
    const own = command({ kind: "json", text: "{}" }, [{ key: "content-type", value: "application/ld+json" }]);
    expect(own.match(/content-type: .*'/gi)).toEqual(["content-type: application/ld+json'"]);
  });

  it("sends a file's content, not its name", () => {
    expect(command({ kind: "file", file: "payloads/a.json" })).toContain("--data-binary '@/w/payloads/a.json'");
  });

  it("sends no content type when Auxin sends none, and no header without a name", () => {
    const shown = command({ kind: "text", text: "hello" }, [{ key: " ", value: "x" }]);
    expect(shown).toBe("curl -X POST 'http://localhost:4000/users' \\\n  -H 'Content-Type:' \\\n  --data-raw 'hello'");
  });

  const copy = async (button: string) => {
    let copied = "";
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (text) => void (copied = text));
    await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === button)!.click());
    return copied;
  };

  it("keeps secrets and extracted tokens as placeholders until you ask for them", async () => {
    const shown = command(
      { kind: "json", text: '{"session":"{{sessionId}}","user":"{{userId}}"}' },
      [{ key: "Authorization", value: "Bearer {{ accessToken }}" }],
      // The secret's name was also used for a value taken from a response.
      { url: "{{base}}/users?t={{pin}}", extracted: { accessToken: "eyJ-live", sessionId: "s-live", pin: "rotated", userId: "42" } },
    );
    expect(shown).toContain("'{{base}}/users?t={{pin}}'");
    expect(shown).toContain("'Authorization: Bearer {{accessToken}}'");
    expect(shown).toContain(`'{"session":"{{sessionId}}","user":"42"}'`);
    expect(await copy("Copy as curl")).toBe(shown);

    const full = await copy("Copy with secrets");
    expect(full).toContain("'{{base}}/users?t=rotated'");
    expect(full).toContain("'Authorization: Bearer eyJ-live'");
    expect(full).toContain(`'{"session":"s-live","user":"42"}'`);
  });

  it("writes placeholders in the URL as they are, and encodes the rest, so that it can be pasted back", () => {
    const shown = command({}, [], { url: "{{DEMAND PROFILE}}/a b/{{my key}}?k={{straße}}&e=é" });
    expect(shown).toContain("'{{DEMAND PROFILE}}/a%20b/{{my key}}?k={{straße}}&e=%C3%A9'");
    expect(parseCurl(shown)!.url).toBe("{{DEMAND PROFILE}}/a%20b/{{my key}}?k={{straße}}&e=%C3%A9");
  });

  it("writes placeholders in a form as they are, and encodes the rest", async () => {
    const form = [
      { key: "pin", value: "{{pin}}" },
      { key: "a b", value: "é&{{plan}}" },
      // No request has filled this one in yet.
      { key: "id", value: "{{ userId }}" },
    ];
    expect(command({ kind: "form", form })).toContain("--data-raw 'pin={{pin}}&a%20b=%C3%A9%26pro&id={{userId}}'");
    expect(await copy("Copy with secrets")).toContain("--data-raw 'pin=1234&a%20b=%C3%A9%26pro&id={{userId}}'");
  });

  it("leaves text alone that only looks like an encoded placeholder", () => {
    expect(command({ kind: "text", text: "%7B%7Bpin%7D%7D" })).toContain("--data-raw '%7B%7Bpin%7D%7D'");
  });

  it("still shows when a value in the URL ends in half an emoji", () => {
    // Services that cut a text at a length send this.
    const title = "cut \ud83d";
    expect(command({}, [], { url: "http://a/?q={{title}}&r=é", extracted: { title } })).toBe("curl -X POST 'http://a/?q=cut%20\ud83d&r=%C3%A9'");
  });

  it("says on Windows which shell the command is for", () => {
    command({ kind: "none" });
    expect(text()).not.toContain("Git Bash");
    act(() => root.unmount());
    computer.isWindows = true;
    onTestFinished(() => void (computer.isWindows = false));
    command({ kind: "none" });
    expect(text()).toContain("For bash, such as Git Bash");
  });
});

describe("a body from a file", () => {
  it.each([
    { system: "Windows", workspace: "C:\\shop", inside: "C:\\shop\\payloads\\a.json", outside: "C:\\other\\a.json" },
    { system: "other systems", workspace: "/shop", inside: "/shop/payloads/a.json", outside: "/other/a.json" },
  ])("is kept in a way that works for the whole team on $system", async ({ workspace, inside, outside }) => {
    const draw = () => {
      const flow = useFlows.getState().flows[doc.path];
      act(() => root.render(<StepDetail doc={flow} step={flow.steps[0] as FlowStep} locked={false} onRemove={() => undefined} />));
    };
    mount({ res }, { ...doc, steps: [{ ...step, body: { kind: "file", text: "", form: [], file: "" } }] });
    act(() => useFlows.setState({ root: workspace }));
    draw();
    const choose = async (file: string) => {
      picked.file = file;
      await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Choose"))!.click());
      draw();
      return host.querySelector<HTMLInputElement>('[aria-label="Body file"]')!.value;
    };
    tab("Body");
    expect(await choose(inside)).toBe("payloads/a.json");
    expect(text()).not.toContain("outside the workspace");
    tab("curl");
    expect(text()).toContain(`@${inside}`);
    tab("Body");
    expect(await choose(outside)).toBe(outside);
    expect(text()).toContain("outside the workspace");
  });
});
