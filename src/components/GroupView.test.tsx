// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rust = vi.hoisted(() => ({ open: new Set<number>(), started: [] as string[], stopped: [] as string[] }));

vi.mock("../lib/api", () => ({
  api: {
    saveConfig: vi.fn(async () => undefined),
    checkPort: vi.fn(async (port: number) => rust.open.has(port)),
    // As on Windows, where it can't be told what a service listens on.
    listeningPorts: vi.fn(async () => ({ 1: null })),
    start: vi.fn(async ({ id }: { id: string }) => {
      rust.started.push(id);
      setStatus(id, "running");
    }),
    stop: vi.fn(async (id: string) => {
      rust.stopped.push(id);
      setStatus(id, "stopped");
    }),
  },
}));
// The rail with tickets and logs below the bar isn't what this is about.
vi.mock("./Board", () => ({ Board: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { DetectedService, ProcStatus } from "../lib/types";
import { stopAll, useStore } from "../state/store";
import { GroupView } from "./GroupView";

let root: Root;
let host: HTMLElement;

const setStatus = (id: string, status: ProcStatus) =>
  useStore.setState((s) => ({ runtime: { ...s.runtime, [id]: { ...s.runtime[id], status, pid: 1, startedAt: Date.now() } } }));
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const click = (text: string) => act(async () => button(text)!.click());
/** As Enter or Space does it: the button has the focus when it's pressed. */
const press = (text: string) =>
  act(async () => {
    button(text)!.focus();
    button(text)!.click();
  });
const focused = () => document.activeElement?.textContent?.trim();
const progress = () => host.querySelector('[role="status"]')?.textContent;

const service = (id: string, name: string, portHint: number | null): DetectedService => ({
  id,
  name,
  path: id,
  kind: "node",
  framework: null,
  suggestions: [],
  defaultCommand: "npm start",
  venv: null,
  portHint,
});

function mount(stages?: string[][], serviceIds = ["/w/db", "/w/orders", "/w/api"]) {
  useStore.setState({
    config: {
      version: 1,
      activeWorkspaceId: "w",
      workspaces: [
        { id: "w", root: "/w", name: "w", overrides: {}, manual: [], hidden: [], groups: [{ id: "g", name: "Shop", serviceIds, layout: "columns", stages }] },
      ],
    },
    detected: [service("/w/db", "db", 5432), service("/w/orders", "orders", 4000), service("/w/api", "api", 3000)],
    runtime: {},
    toasts: [],
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<GroupView id="g" />));
}

beforeEach(() => {
  vi.useFakeTimers();
  rust.open.clear();
  rust.started = [];
  rust.stopped = [];
});
afterEach(() => {
  act(() => {
    stopAll();
    root.unmount();
    vi.advanceTimersByTime(250); // the look that was still to come
  });
  host.remove();
  vi.useRealTimers();
});

describe("starting a group", () => {
  it("shows which stage it's at and who it waits for, then only Stop all", async () => {
    mount([["/w/db"], ["/w/orders"], ["/w/api"]]);
    await click("Start all");
    expect(progress()).toBe("Starting 1 of 3: waiting for db");
    expect(button("Start all")).toBeUndefined();
    expect(rust.started).toEqual(["/w/db"]);

    rust.open.add(5432);
    await pass(300);
    expect(progress()).toBe("Starting 2 of 3: waiting for orders");
    rust.open.add(4000);
    await pass(300);
    rust.open.add(3000);
    await pass(300);
    expect(progress()).toBeUndefined();
    expect(button("Cancel")).toBeUndefined();
    expect(button("Stop all")).toBeDefined();
    expect(button("Start the rest")).toBeUndefined();
  });

  it("leaves out the count when everything starts together", async () => {
    mount();
    await click("Start all");
    expect(progress()).toBe("Starting: waiting for db, orders, api");
    rust.open.add(4000);
    await pass(300);
    expect(progress()).toBe("Starting: waiting for db, api");
  });

  it("Cancel ends the start, and the rest can be started afterwards", async () => {
    mount([["/w/db"], ["/w/orders", "/w/api"]]);
    await click("Start all");
    await click("Cancel");
    expect(progress()).toBeUndefined();
    rust.open.add(5432);
    await pass(1_000);
    expect(rust.started).toEqual(["/w/db"]);
    expect(rust.stopped).toEqual([]);

    await click("Start the rest");
    await pass(0);
    expect(rust.started).toEqual(["/w/db", "/w/orders", "/w/api"]);
  });

  it("Stop all works while it's starting", async () => {
    mount([["/w/db"], ["/w/api"]], ["/w/db", "/w/api"]);
    await click("Start all");
    await click("Stop all");
    expect(rust.stopped).toEqual(["/w/db"]);
    expect(progress()).toBeUndefined();
    expect(button("Start all")).toBeDefined();
  });

  it("keeps the keyboard focus in the bar when the pressed button goes away", async () => {
    mount([["/w/db"], ["/w/orders", "/w/api"]]);
    await press("Start all");
    expect(focused()).toBe("Stop all");
    await press("Cancel");
    expect(focused()).toBe("Stop all");
    await press("Start the rest");
    expect(focused()).toBe("Stop all");

    // Cancel also goes away by itself, when everything is up.
    act(() => button("Cancel")!.focus());
    rust.open.add(5432);
    await pass(300);
    expect(focused()).toBe("Cancel");
    rust.open.add(4000).add(3000);
    await pass(300);
    expect(button("Cancel")).toBeUndefined();
    expect(focused()).toBe("Stop all");
  });

  it("leaves the focus alone when it's somewhere else", async () => {
    mount([["/w/db"]], ["/w/db"]);
    await press("Start all");
    const name = host.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
    act(() => name.focus());
    rust.open.add(5432);
    await pass(1_000);
    expect(progress()).toBeUndefined();
    expect(document.activeElement).toBe(name);
  });

  it("offers Stop all from the first moment, before any process exists", async () => {
    mount([["/w/db"]], ["/w/db"]);
    act(() => button("Start all")!.click());
    expect(rust.started).toEqual([]);
    await click("Stop all");
    await pass(1_000);
    expect(rust.started).toEqual([]);
    expect(button("Start all")).toBeDefined();
  });

  it("doesn't offer to start the rest when the rest has finished its work", async () => {
    mount(undefined, ["/w/db", "/w/api"]);
    act(() => {
      setStatus("/w/api", "running");
      setStatus("/w/db", "exited");
    });
    expect(button("Start the rest")).toBeUndefined();
    act(() => setStatus("/w/db", "crashed"));
    expect(button("Start the rest")).toBeDefined();
  });

  it("has nothing to start in an empty group", () => {
    mount(undefined, []);
    expect(button("Start all")!.disabled).toBe(true);
  });
});
