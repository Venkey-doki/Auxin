// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({ api: { auxinWrite: vi.fn(async () => undefined), saveConfig: vi.fn(async () => undefined) } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { useFlows } from "../flows/store";
import type { DetectedService } from "../lib/types";
import { useStore } from "../state/store";
import { MapScreen } from "./MapScreen";
import { emptyTopology } from "./model";
import { recordObserved, useMap } from "./store";

const node = { key: "redis@localhost:6379", kind: "cache" as const, label: "redis", tech: "redis" };
const service = (name: string) =>
  ({ id: `/w/${name}`, name, path: `/w/${name}`, kind: "node", suggestions: [], defaultCommand: "x" }) as unknown as DetectedService;

let root: Root;
let host: HTMLElement;
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === name || b.getAttribute("aria-label") === name)!;
const click = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
/** The links that are drawn, by node key. */
const links = () => [...host.querySelectorAll("button")].flatMap((b) => /^(\S+ to \S+): .* source/.exec(b.getAttribute("aria-label") ?? "")?.[1] ?? []).sort();
const infrastructure = () => host.querySelector('[aria-label="Infrastructure"]')!.textContent;
/** What compose says of that server. Discovery can't always read the port. */
const compose = (key: string, endpoint?: string) => ({ key, kind: "cache" as const, label: key, tech: "redis", endpoint, evidence: [] });
const scan = (nodes: ReturnType<typeof compose>[], links: [string, string][] = []) =>
  act(() => useMap.setState({ discovery: { nodes, edges: links.map(([from, to]) => ({ from, to, kind: "cache", evidence: [] })) } }));
const fill = (label: string, value: string) =>
  act(() => {
    const el = document.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });

beforeEach(() => {
  vi.useFakeTimers();
  useStore.setState({
    config: { version: 1, activeWorkspaceId: "w", workspaces: [{ id: "w", root: "/w", name: "w", overrides: {}, manual: [], hidden: [], groups: [] }] },
    detected: [service("api")],
    runtime: {},
  });
  useFlows.setState({ root: "/w", flows: {} });
  useMap.setState({ root: "/w", file: emptyTopology(), observed: [], discovery: { nodes: [], edges: [] }, discovering: false, broken: null });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root.render(<MapScreen />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.runAllTimers();
  vi.useRealTimers();
});

it("says where a service is, also one that is the workspace's own folder", () => {
  act(() => useStore.setState({ detected: [service("api"), { ...service("w"), id: "/w", path: "/w" }] }));
  const titleOf = (name: string) => [...host.querySelectorAll<HTMLElement>("[title]")].find((el) => el.textContent.startsWith(name))?.title;
  expect([titleOf("api"), titleOf("w")]).toEqual(["api", "The workspace folder"]);
});

describe("a server seen in traces, on the Map screen", () => {
  beforeEach(() => act(() => recordObserved("/w", [{ from: "api", to: node.key, source: "otel", detail: "api used redis", node }])));

  it("is listed with its address, how it was found and who uses it", () => {
    expect(infrastructure()).toContain("redisredis · localhost:6379Seen in OpenTelemetry spans · used by api");
  });

  it("stays with its link once you keep that, after runs no longer show it", () => {
    click(host.querySelector('[aria-label^="api to redis@localhost:6379"]')!);
    click(button("Keep link"));
    act(() => useMap.setState({ observed: [] }));
    expect(infrastructure()).toContain("Added by you · used by api");
  });

  it("goes away when you remove it, also when it's seen again, until you bring it back", () => {
    click(button("Remove redis from the map"));
    act(() => recordObserved("/w", [{ from: "api", to: node.key, source: "otel", detail: "again", node }]));
    expect(infrastructure()).not.toContain("used by api");
    expect(infrastructure()).toContain("Removed by youredis@localhost:6379");
    click(button("Bring back"));
    expect(infrastructure()).toContain("used by api");
  });

  it("keeps its own link when you keep the one to a server elsewhere, and the other way round", () => {
    const office = { ...node, key: "redis@10.0.0.6:6379" };
    act(() => useStore.setState({ detected: [service("api"), service("model")] }));
    act(() => recordObserved("/w", [{ from: "model", to: office.key, source: "otel", detail: "", node: office }]));
    for (const link of [`api to ${node.key}`, `model to ${office.key}`]) {
      act(() => useMap.setState({ file: emptyTopology() }));
      click(host.querySelector(`[aria-label^="${link}"]`)!);
      click(button("Keep link"));
      expect(links()).toEqual([`api to ${node.key}`, `model to ${office.key}`]);
      expect(infrastructure()).toMatch(/10\.0\.0\.6:6379.*used by model.*localhost:6379.*used by api/);
    }
  });

  it("stays removed when a compose file names it later, until you bring it back", () => {
    click(host.querySelector('[aria-label^="api to redis@localhost:6379"]')!);
    click(button("Remove"));
    scan([compose("cache", "localhost:6379")]);
    expect(links()).toEqual([]);
    expect(infrastructure()).toContain("Removed by youapi → redis@localhost:6379");
    click(button("Bring back"));
    expect(links()).toEqual(["api to cache"]);
  });

  it("can be removed as a duplicate, and the node it's a duplicate of stays with its links", () => {
    act(() => useStore.setState({ detected: [service("api"), service("worker")] }));
    // Two containers have ports that can't be read, so nothing says whose this one is.
    scan([compose("cache"), compose("sessions")], [["worker", "cache"]]);
    expect(links()).toEqual(["api to redis@localhost:6379", "worker to cache"]);
    click(button("Remove redis from the map"));
    expect(links()).toEqual(["worker to cache"]);
    scan([compose("cache", "localhost:6379"), compose("sessions")], [["worker", "cache"]]);
    expect(links()).toEqual(["api to cache", "worker to cache"]);
  });

  it("gets its links back when you add it again under a better name", () => {
    click(button("Remove redis from the map"));
    click(button("Node"));
    fill("Kind", "cache");
    fill("Name", "Main cache");
    fill("Endpoint", "localhost:6379");
    act(() => void document.querySelector("form")!.requestSubmit());
    expect(infrastructure()).toContain("Main cachelocalhost:6379Added by you · used by api");
    expect(links()).toEqual(["api to main-cache"]);
  });

  it.each(["the link", "the node"])("isn't back as kept by you when you removed %s under the name compose gave it", (what) => {
    click(host.querySelector('[aria-label^="api to redis@localhost:6379"]')!);
    click(button("Keep link"));
    scan([compose("cache", "localhost:6379")]);
    if (what === "the node") click(button("Remove cache from the map"));
    else {
      click(host.querySelector('[aria-label^="api to cache"]')!);
      click(button("Remove"));
    }
    expect(links()).toEqual([]);
    expect(useMap.getState().file.edges).toEqual([]);
    // On a git branch without the compose file, a week later.
    act(() => useMap.setState({ observed: [] }));
    scan([]);
    expect(links()).toEqual([]);
    expect(infrastructure()).not.toContain("used by");
  });
});

describe("a server on this machine, saved when each of its names was a node of its own", () => {
  const db = "postgres@localhost:5432";
  const byIp = "postgres@127.0.0.1:5432";
  const place = () => {
    const { left, top } = host.querySelector<HTMLElement>('[title^="Database"]')!.style;
    return [left, top];
  };
  beforeEach(() =>
    act(() =>
      useMap.setState({
        discovery: {
          nodes: [{ key: db, kind: "database", label: "postgres", tech: "postgres", endpoint: "localhost:5432", evidence: [] }],
          edges: [{ from: "api", to: db, kind: "database", evidence: [], written: [byIp] }],
        },
      }),
    ),
  );

  it("is where you put it, until you move it", () => {
    act(() => useMap.setState({ file: { ...emptyTopology(), positions: { [byIp]: { x: 710, y: 330 } } } }));
    expect(place()).toEqual(["710px", "330px"]);
    act(() => useMap.setState({ file: { ...emptyTopology(), positions: { [byIp]: { x: 710, y: 330 }, [db]: { x: 40, y: 50 } } } }));
    expect(place()).toEqual(["40px", "50px"]);
  });

  it("isn't listed as removed when you only removed a duplicate of it", () => {
    const edges = [{ from: "api", to: db, kind: "database" as const, evidence: [], written: [byIp, db] }];
    act(() => useMap.setState({ discovery: { ...useMap.getState().discovery!, edges }, file: { ...emptyTopology(), removed: [db, `api→${db}`] } }));
    expect(links()).toEqual([`api to ${db}`]);
    expect(infrastructure()).not.toContain("Removed by you");
  });

  it("is removed and brought back as one, by all of its names", () => {
    click(button("Remove postgres from the map"));
    expect(useMap.getState().file.removed).toEqual([db, byIp]);
    expect(infrastructure()).toContain(`Removed by you${db}Scanning again`);
    click(button("Bring back"));
    expect(useMap.getState().file.removed).toEqual([]);
    expect(links()).toEqual([`api to ${db}`]);
  });

  it("is listed as removed by the name you removed, and comes back from there", () => {
    act(() => useMap.setState({ file: { ...emptyTopology(), removed: [`api→${byIp}`] } }));
    expect(links()).toEqual([]);
    expect(infrastructure()).toContain(`Removed by youapi → ${byIp}`);
    click(button("Bring back"));
    expect(links()).toEqual([`api to ${db}`]);
  });
});
