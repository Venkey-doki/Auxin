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
    const cache = { key: "cache", kind: "cache" as const, label: "cache", tech: "redis", endpoint: "localhost:6379", evidence: [] };
    act(() => useMap.setState({ discovery: { nodes: [cache], edges: [] } }));
    expect(links()).toEqual([]);
    expect(infrastructure()).toContain("Removed by youapi → redis@localhost:6379");
    click(button("Bring back"));
    expect(links()).toEqual(["api to cache"]);
  });
});
