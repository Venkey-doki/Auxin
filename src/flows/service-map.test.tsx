// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({
  api: { saveConfig: vi.fn(async () => undefined), auxinRead: vi.fn(async () => "{}"), auxinWrite: vi.fn(async () => undefined) },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { api, type Span } from "../lib/api";
import type { DetectedService } from "../lib/types";
import { emptyTopology, type NodeKind } from "../map/model";
import { recordObserved, useMap } from "../map/store";
import { useStore } from "../state/store";
import { blankStep, newFlow, serializeFlow, type FlowDoc } from "./model";
import type { StepOutcome } from "./runner";
import { ServiceMap } from "./ServiceMap";
import { rk, useFlows } from "./store";
import type { Hop, TraceResult } from "./trace";

const doc: FlowDoc = {
  ...newFlow("flows/f.flow.json", "F"),
  steps: [
    { ...blankStep(1), id: "a" },
    { ...blankStep(2), id: "b" },
  ],
  services: ["gw", "worker"].map((name) => ({ ref: name, alias: name })),
};
const hop = (alias: string, ms: number, ok = true): Hop => ({ service: `/w/${alias}`, alias, ms, ok, approx: false });
const detected = (name: string) =>
  ({ id: `/w/${name}`, name, path: `/w/${name}`, kind: "node", suggestions: [], defaultCommand: "x" }) as unknown as DetectedService;

let root: Root;
let host: HTMLElement;
const open = (stepId: string) =>
  act(() => root.render(<ServiceMap doc={useFlows.getState().flows[doc.path]} openId={stepId} height={280} setHeight={() => undefined} />));
/** What a send's trace says now; no hops while it has none. */
const show = (reqId: string, ...hops: Hop[]) => {
  const trace: TraceResult = { lines: [], nearby: [], hops, matchedBy: [], unavailable: [], traffic: [], source: "otel" };
  const out = { state: "passed", reqId, trace: hops.length ? trace : undefined } as StepOutcome;
  act(() => useFlows.setState({ responses: { [rk(doc.path, "a")]: out } }));
};
const marks = () =>
  [...host.querySelectorAll('[aria-label="Passed"], [aria-label="Failed"], [aria-label="In progress"]')]
    .map((m) => `${m.parentElement!.querySelector(".truncate")!.textContent}: ${m.getAttribute("aria-label")}`)
    .join(", ");
/** Each different picture the map shows from now on; by default until nothing moves any more. */
function play(ms = 3000) {
  const seen = [marks()];
  // In small steps, because each one lets React draw and set its next timer.
  for (let t = 0; t < ms; t += 20) {
    act(() => vi.advanceTimersByTime(20));
    if (marks() !== seen[seen.length - 1]) seen.push(marks());
  }
  return seen;
}

beforeEach(() => {
  vi.useFakeTimers();
  useStore.setState({
    config: { version: 1, activeWorkspaceId: "w", workspaces: [{ id: "w", root: "/w", name: "w", overrides: {}, manual: [], hidden: [], groups: [] }] },
    detected: [detected("gw"), detected("worker")],
    runtime: {},
  });
  useFlows.setState({ root: "/w", loaded: true, flows: { [doc.path]: doc }, responses: {}, runs: {} });
  useMap.setState({ root: "/w", file: emptyTopology(), observed: [], discovery: { nodes: [], edges: [] }, discovering: false, broken: null });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  open("a");
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.runAllTimers();
  vi.useRealTimers();
});

describe("a request's path on the map", () => {
  it("lights up service by service, and again for the next send", () => {
    show("r1", hop("gw", 40), hop("worker", 30, false));
    const path = ["gw: In progress", "gw: Passed", "gw: Passed, worker: In progress", "gw: Passed, worker: Failed"];
    expect(play()).toEqual(path);
    show("r2");
    expect(marks()).toBe("");
    show("r2", hop("gw", 40), hop("worker", 30, false));
    expect(play()).toEqual(path);
  });

  it("isn't played again when late spans change a time or a result", () => {
    show("r1", hop("gw", 40), hop("worker", 5));
    play();
    show("r1", hop("gw", 40), hop("worker", 3000));
    expect(play()).toEqual(["gw: Passed, worker: Passed"]);
    expect(host.textContent).toContain("3.00s");
    show("r1", hop("gw", 40), hop("worker", 3000, false));
    expect(play()).toEqual(["gw: Passed, worker: Failed"]);
  });

  it("goes on from where it is when spans come while it plays", () => {
    show("r1", hop("gw", 40), hop("worker", 5));
    play(400);
    show("r1", hop("gw", 45), hop("worker", 3000));
    expect(play()).toEqual(["gw: Passed, worker: In progress", "gw: Passed, worker: Passed"]);
  });

  it("plays only the service that is new, also when it comes first on the path", () => {
    // The first service's own span ends last, so it can arrive after the others.
    show("r1", hop("worker", 5));
    play();
    show("r1", hop("gw", 40), hop("worker", 5));
    expect(play()).toEqual(["worker: Passed", "gw: In progress, worker: Passed", "gw: Passed, worker: Passed"]);
  });
});

describe("what a request used, on the map", () => {
  const span = (
    spanId: string,
    service: string,
    startMs: number,
    durationMs: number,
    attributes: Record<string, string> = {},
    p: Partial<Span> = {},
  ): Span => ({
    traceId: "t",
    spanId,
    parentSpanId: "server",
    name: spanId,
    kind: "client",
    service,
    startMs,
    durationMs,
    status: "unset",
    statusMessage: null,
    attributes: Object.entries(attributes),
    links: [],
    ...p,
  });
  const emails = { "messaging.system": "aws_sqs", "messaging.destination.name": "emails" };
  const server = span("server", "gw", 0, 40, {}, { kind: "server", parentSpanId: null });
  const get = span("get", "gw", 2, 1, { "db.system": "redis", "server.address": "localhost" });
  const send = span("send", "gw", 30, 5, emails, { kind: "producer" });
  const work = span("work", "worker", 335, 80, emails, { kind: "consumer", parentSpanId: "send" });

  const seen = (from: string, key: string, kind: NodeKind, tech: string) => ({
    from,
    to: key,
    source: "otel" as const,
    detail: "",
    node: { key, kind, label: key.split("@")[key.startsWith("sqs") ? 1 : 0], tech },
  });
  const redis = (key: string, endpoint?: string) => ({ key, kind: "cache" as const, label: key, tech: "redis", endpoint, evidence: [] });
  const onMap = () =>
    act(() =>
      recordObserved("/w", [
        seen("gw", "redis@localhost:6379", "cache", "redis"),
        seen("gw", "sqs@emails", "queue", "sqs"),
        seen("worker", "sqs@emails", "queue", "sqs"),
      ]),
    );
  const used = (id: string, p: Partial<StepOutcome>) =>
    act(() =>
      useFlows.setState((s) => ({
        responses: { ...s.responses, [rk(doc.path, id)]: { state: "passed", reqId: `r-${id}`, traceId: "t", ...p } as StepOutcome },
      })),
    );
  const card = (label: string) => [...host.querySelectorAll<HTMLElement>(".cursor-grab")].find((n) => n.querySelector(".truncate")!.textContent === label);
  const drag = (label: string, by: number) => {
    HTMLElement.prototype.setPointerCapture ??= () => undefined;
    const point = (type: string, clientX: number) =>
      act(() => void card(label)!.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX, clientY: 0 })));
    point("pointerdown", 0);
    point("pointermove", by);
    point("pointerup", by);
  };
  const cards = () => [...host.querySelectorAll(".cursor-grab")].map((n) => n.querySelector(".truncate")!.textContent);
  const links = () => [...host.querySelectorAll('button[aria-label*=" to "]')].map((b) => b.getAttribute("aria-label")!.split(":")[0]);

  beforeEach(onMap);

  it("is there for that request only, and lights up with it", () => {
    expect(cards()).toEqual(["gw", "worker"]);
    used("a", { spans: [server, get, send, work], journeyState: "done" });
    expect(cards()).toEqual(["gw", "worker", "redis", "emails"]);
    expect(links()).toEqual(expect.arrayContaining(["gw to redis@localhost", "gw to sqs@emails", "worker to sqs@emails"]));
    expect(play().pop()).toBe("gw: Passed, worker: Passed, redis: Passed, emails: Passed");
    used("b", { spans: [server], journeyState: "done" });
    open("b");
    expect(cards()).toEqual(["gw", "worker"]);
  });

  it("is never written to the flow file, not even when you move it", () => {
    used("a", { spans: [server, get], journeyState: "done" });
    const before = serializeFlow(useFlows.getState().flows[doc.path]).text;
    vi.mocked(api.auxinWrite).mockClear();
    const left = parseFloat(card("redis")!.style.left);
    drag("redis", 500);
    expect(parseFloat(card("redis")!.style.left)).toBeGreaterThan(left);
    act(() => vi.advanceTimersByTime(5000));
    expect(serializeFlow(useFlows.getState().flows[doc.path]).text).toBe(before);
    expect(vi.mocked(api.auxinWrite).mock.calls.filter(([, path]) => path !== "runs/observed.json")).toEqual([]);
  });

  it("goes back next to its service when you arrange the map, which places only the services", () => {
    used("a", { spans: [server, get, send], journeyState: "done" });
    const place = () => [card("redis")!.style.left, card("redis")!.style.top];
    const before = place();
    drag("redis", 500);
    expect(place()).not.toEqual(before);
    act(() => host.querySelector<HTMLElement>('[aria-label="Auto-arrange"]')!.click());
    open("a");
    expect(place()).toEqual(before);
    expect(useFlows.getState().flows[doc.path].services).toEqual([
      { ref: "gw", alias: "gw", x: 0, y: 0 },
      { ref: "worker", alias: "worker", x: 0, y: 100 },
    ]);
  });

  it("isn't shown once you removed it from the project map", () => {
    act(() => useMap.setState({ file: { ...emptyTopology(), removed: ["redis@localhost:6379"] } }));
    used("a", { spans: [server, get], journeyState: "done" });
    expect(cards()).toEqual(["gw", "worker"]);
  });

  it("isn't taken for another server of the same kind when you removed it", () => {
    act(() => {
      useMap.setState({
        file: { ...emptyTopology(), removed: ["cache"] },
        discovery: { nodes: [redis("cache", "localhost:6379"), redis("sessions")], edges: [] },
      });
    });
    used("a", { spans: [server, get], journeyState: "done" });
    expect(cards()).toEqual(["gw", "worker"]);
  });

  it("is the node the project map links to, also when that is a guess", () => {
    // Its port on this machine isn't known.
    const cache = { ...redis("cache"), evidence: [{ source: "compose" as const, confidence: "declared" as const, detail: "" }] };
    act(() => {
      useMap.setState({ observed: [], discovery: { nodes: [cache], edges: [] } });
      recordObserved("/w", [seen("gw", "redis@localhost:6379", "cache", "redis"), seen("worker", "redis@cache:6379", "cache", "redis")]);
    });
    used("a", { spans: [server, get], journeyState: "done" });
    expect(cards()).toEqual(["gw", "worker", "cache"]);
    expect(links()).toContain("gw to cache");
  });

  it("shows where the request is while it's still going: the queue its message waits in, then the service that has it", () => {
    used("a", { spans: [server, get, send], journeyState: "live" });
    expect(play().pop()).toBe("gw: Passed, redis: Passed, emails: In progress");
    expect(host.textContent).toContain("Path of request 1 · now at emails");
    used("a", { spans: [server, get, send, work], journeyState: "live" });
    // It goes on from there instead of starting over.
    expect(play()).toEqual([
      "gw: Passed, redis: Passed, emails: Passed",
      "gw: Passed, worker: In progress, redis: Passed, emails: Passed",
      "gw: Passed, worker: Passed, redis: Passed, emails: Passed",
    ]);
    expect(host.textContent).toContain("Path of request 1 · last seen at worker");
    used("a", { spans: [server, get, send, work], journeyState: "done" });
    expect(host.textContent).not.toContain("last seen");
  });

  it("stops saying a message is in progress once Auxin stopped listening", () => {
    used("a", { spans: [server, send], journeyState: "waiting" });
    expect(play().pop()).toBe("gw: Passed, emails: Passed");
    expect(host.textContent).toContain("Path of request 1 · last seen at emails");
  });

  it("lights the path of a request that got no answer", () => {
    used("a", { state: "error", error: "timed out", spans: [server, { ...get, status: "error" }], journeyState: "done" });
    expect(play().pop()).toBe("gw: Passed, redis: Failed");
  });

  it("keeps a link to it on the project map after runs stop showing it", () => {
    used("a", { spans: [server, get], journeyState: "done" });
    const click = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    click(host.querySelector('[aria-label^="gw to redis"]')!);
    expect(host.textContent).toContain("gwredisSeen at runtime");
    click([...host.querySelectorAll("button")].find((b) => b.textContent.trim() === "Keep link")!);
    expect(useMap.getState().file).toMatchObject({ nodes: [{ key: "redis@localhost:6379" }], edges: [{ from: "gw", to: "redis@localhost:6379" }] });
  });

  it("a link you kept can be removed here under the name that a file gave its server since", () => {
    const kept = { nodes: [{ key: "redis@localhost:6379", kind: "cache" as const, label: "redis", endpoint: "localhost:6379" }] };
    const edges = [{ from: "gw", to: "redis@localhost:6379", kind: "cache" as const }];
    act(() => useMap.setState({ file: { ...emptyTopology(), ...kept, edges }, discovery: { nodes: [redis("cache", "localhost:6379")], edges: [] } }));
    used("a", { spans: [server, get], journeyState: "done" });
    const click = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    click(host.querySelector('[aria-label^="gw to cache"]')!);
    click([...host.querySelectorAll("button")].find((b) => b.textContent.trim() === "Remove")!);
    expect(links()).not.toContain("gw to cache");
    expect(useMap.getState().file).toMatchObject({ edges: [], removed: ["gw→cache"] });
  });

  it.each([
    { system: "Windows", workspace: "C:\\shop", path: (name: string) => `C:\\shop\\apps\\${name}` },
    { system: "other systems", workspace: "/shop", path: (name: string) => `/shop/apps/${name}` },
  ])("finds the services of a flow that a team shares on $system, and adds more in the same way", ({ workspace, path }) => {
    const at = (name: string) => ({ ...detected(name), id: path(name), path: path(name) });
    const config = useStore.getState().config;
    act(() => {
      useStore.setState({ config: { ...config, workspaces: [{ ...config.workspaces[0], root: workspace }] }, detected: [at("gw"), at("worker")] });
      useFlows.setState({ root: workspace, flows: { [doc.path]: { ...doc, services: [{ ref: "apps/gw", alias: "gw" }] } } });
    });
    open("a");
    expect(host.textContent).not.toContain("missing");
    const click = (label: string) => act(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === label)!.click());
    const services = () => useFlows.getState().flows[doc.path].services.map((s) => s.ref);
    click("Services");
    click("worker");
    expect(services()).toEqual(["apps/gw", "apps/worker"]);
    click("gw");
    expect(services()).toEqual(["apps/worker"]);
  });

  it("knows which services are in the flow: also the workspace's own folder, and not one that is only called the same", () => {
    const [own, nested] = [detected("w"), detected("gw")].map((d, i) => ({ ...d, path: ["/w", "/w/apps/gw"][i], id: ["/w", "/w/apps/gw"][i] }));
    act(() => {
      useStore.setState({ detected: [own, detected("gw"), nested] });
      useFlows.setState({ flows: { [doc.path]: { ...doc, services: ["/w", "gw"].map((ref) => ({ ref, alias: ref })) } } });
    });
    open("a");
    expect(host.textContent).not.toContain("missing");
    act(() => [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === "Services")!.click());
    const listed = [...document.querySelectorAll('[role="menuitem"], [role="menu"] button')].filter((b) => /^(w|gw)$/.test(b.textContent.trim()));
    expect(listed.map((b) => `${b.textContent.trim()}: ${b.querySelector("svg") ? "in" : "out"}`).sort()).toEqual(["gw: in", "gw: out", "w: in"]);
  });

  it.each([
    { saved: "C:\\shop\\gw", root: "C:\\shop", path: "C:\\shop\\gw", key: "gw" },
    { saved: "/shop/gw", root: "/shop", path: "/shop/gw", key: "gw" },
    { saved: "/shop/gw", root: "/shop/", path: "/shop/gw", key: "gw" },
    { saved: "/shop", root: "/shop", path: "/shop", key: "." },
  ])("the menu takes a service out that has the ref $saved, and puts it back as $key", ({ saved, root: workspace, path, key }) => {
    const config = useStore.getState().config;
    act(() => {
      useStore.setState({
        config: { ...config, workspaces: [{ ...config.workspaces[0], root: workspace }] },
        detected: [{ ...detected("gw"), id: path, path }],
      });
      useFlows.setState({ root: workspace, flows: { [doc.path]: { ...doc, services: [{ ref: saved, alias: "gw" }] } } });
    });
    open("a");
    const click = (label: string) => act(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === label)!.click());
    const services = () => useFlows.getState().flows[doc.path].services;
    click("Services");
    click("gw");
    expect(services()).toEqual([]);
    open("a");
    click("gw");
    expect(services()).toEqual([{ ref: key, alias: "gw" }]);
  });

  it("says in words which folder is the workspace's own", () => {
    const own = { ...detected("w"), id: "/w", path: "/w" };
    const titles = (services: DetectedService[]) => {
      act(() => useStore.setState({ detected: services }));
      act(() => useFlows.setState({ flows: { [doc.path]: { ...doc, services: [".", "gw"].map((ref) => ({ ref, alias: ref })) } } }));
      open("a");
      return [...host.querySelectorAll("[title]")].map((e) => (e as HTMLElement).title).filter((t) => /stopped|service in/.test(t));
    };
    expect(titles([own, detected("gw")])).toEqual(["The workspace folder · stopped", "gw · stopped"]);
    expect(titles([])).toEqual(["The workspace folder isn't a service in this workspace", "gw isn't a service in this workspace"]);
  });

  it("tells a server from a service of the flow with the same name", () => {
    act(() => useMap.setState({ observed: [], discovery: { nodes: [redis("worker")], edges: [] } }));
    // The service's own key is its folder, so both are on the project map.
    act(() => useFlows.setState({ flows: { [doc.path]: { ...doc, services: [doc.services[0], { ref: "apps/worker", alias: "worker" }] } } }));
    act(() => useStore.setState({ detected: [detected("gw"), { ...detected("worker"), id: "/w/apps/worker", path: "/w/apps/worker" }] }));
    used("a", { spans: [server, get], journeyState: "done" });
    open("a");
    expect(play().pop()).toBe("gw: Passed, worker: Passed");
    expect(cards()).toEqual(["gw", "worker", "worker"]);
    expect(host.querySelectorAll('[aria-label="Passed"]')).toHaveLength(2);
  });
});
