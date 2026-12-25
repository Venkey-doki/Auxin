// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rust = vi.hoisted(() => ({ started: [] as string[], stopped: [] as string[] }));

vi.mock("../lib/api", () => ({
  api: {
    saveConfig: vi.fn(async () => undefined),
    checkPort: vi.fn(async () => false),
    listeningPorts: vi.fn(async () => ({})),
    openPorts: vi.fn(async () => []),
    start: vi.fn(async ({ id }: { id: string }) => void rust.started.push(id)),
    stop: vi.fn(async (id: string) => void rust.stopped.push(id)),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { DetectedService } from "../lib/types";
import { clearLogs } from "../state/logs";
import { endedOutside, startedOutside, stopAll, useStore } from "../state/store";
import { CommandPalette } from "./CommandPalette";
import { GroupView } from "./GroupView";
import { Overview } from "./Overview";
import { ServiceView } from "./ServiceView";
import { Sidebar } from "./Sidebar";

/** What happens to a service that `auxin run` started in a terminal, wherever the app shows it. */

const [ORDERS, WEB] = ["/w/orders", "/w/web"];
const NOTICE = "orders is already running outside Auxin";
let root: Root;
let host: HTMLElement;

const service = (name: string): DetectedService => ({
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

function mount(view: ReactNode) {
  act(() => root.render(view));
}
const text = () => document.body.textContent ?? "";
const buttons = () => [...document.querySelectorAll("button")];
const button = (name: string) => buttons().find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name);
const click = (name: string) => act(async () => button(name)!.click());
const toasts = () => useStore.getState().toasts.map((t) => t.title);
const web = (status: "running" | "stopped") => act(() => useStore.setState((s) => ({ runtime: { ...s.runtime, [WEB]: { status, startedAt: 0 } } })));

beforeEach(() => {
  rust.started = [];
  rust.stopped = [];
  const groups = [{ id: "g", name: "Shop", serviceIds: [ORDERS, WEB], layout: "columns" as const }];
  useStore.setState({
    config: { version: 1, activeWorkspaceId: "w", workspaces: [{ id: "w", root: "/w", name: "w", overrides: {}, manual: [], hidden: [], groups }] },
    detected: [service("orders"), service("web")],
    runtime: {},
    toasts: [],
    launches: {},
  });
  startedOutside(ORDERS, 4242, "npm run dev");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => {
    stopAll();
    root.unmount();
  });
  host.remove();
  clearLogs([ORDERS, WEB]);
});

describe("a service running outside Auxin", () => {
  it("is on the board, says so, and offers no Stop or Restart", async () => {
    mount(<Overview />);
    expect(text()).toContain("1 of 2 services running");
    expect(text()).toContain("Running outside Auxin");
    expect(button("Stop orders")).toBeUndefined();
    expect(button("Restart orders")).toBeUndefined();
    expect(button("Start orders")!.getAttribute("aria-disabled")).toBe("true");
    expect(button("Start orders")!.title).toBe("Already running outside Auxin");

    await click("Start orders");
    expect(toasts()).toEqual([NOTICE]);
    expect(rust).toEqual({ started: [], stopped: [] });

    act(() => clearLogs([ORDERS]));
    expect(text()).toContain("Its output stays in its own terminal.");
    act(() => endedOutside(ORDERS, 0));
    expect(text()).not.toContain("Running outside Auxin");
  });

  it("is on its own page, which says where its output is and takes no input for it", () => {
    mount(<ServiceView id={ORDERS} />);
    expect(text()).toContain("Running outside Auxin");
    expect(text()).toContain("pid 4242");
    const input = host.querySelector<HTMLInputElement>('[aria-label="Send input to process"]')!;
    expect(input.disabled).toBe(true);
    expect(input.placeholder).toBe("Type in the terminal it runs in");
    act(() => clearLogs([ORDERS]));
    expect(text()).toContain("Its output stays in its own terminal.");
  });

  it("isn't restarted to apply new settings", async () => {
    mount(<ServiceView id={ORDERS} />);
    await click("Command & settings");
    await click("Send OpenTelemetry traces to Auxin");
    expect(useStore.getState().config.workspaces[0].overrides[ORDERS]).toEqual({ otel: true });
    expect(button("Restart now")).toBeUndefined();
  });

  it("says so in the sidebar, where Stop all is only for Auxin's own", async () => {
    mount(<Sidebar />);
    expect(button("Stop orders")).toBeUndefined();
    expect(text()).toContain("Running outside Auxin");
    expect(text()).toContain("1 running");
    expect(button("Stop all")).toBeUndefined();
    await click("Start orders");
    expect(toasts()).toEqual([NOTICE]);

    web("running");
    expect(text()).toContain("2 running");
    await click("Stop all");
    expect(rust.stopped).toEqual([WEB]);
  });

  it("can't be stopped from the command palette, and Start says that it's running", async () => {
    mount(<CommandPalette />);
    act(() => useStore.setState({ paletteOpen: true }));
    const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
    expect(options()).toContain("Start ordersAlready running outside Auxin");
    expect(options()).toContain("Start webService");
    expect(options().some((o) => o?.startsWith("Stop orders"))).toBe(false);
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.startsWith("Start orders"))!.click());
    expect(toasts()).toEqual([NOTICE]);
  });

  it("leaves a group with Start for the others, and Stop all only once one of those runs", async () => {
    mount(<GroupView id="g" />);
    expect(button("Stop all")).toBeUndefined();
    await click("Start all");
    expect(rust.started).toEqual([WEB]);
    act(() => useStore.setState({ launches: {} }));
    web("running");
    await click("Stop all");
    expect(rust.stopped).toEqual([WEB]);
  });
});
