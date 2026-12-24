// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const saved = vi.hoisted(() => ({ config: "" }));

vi.mock("../lib/api", () => ({
  api: {
    saveConfig: vi.fn(async (text: string) => void (saved.config = text)),
    checkPort: vi.fn(async () => false),
    listeningPorts: vi.fn(async () => ({})),
    start: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
  },
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(), revealItemInDir: vi.fn() }));
// Tickets and logs aren't what this is about.
vi.mock("./Board", () => ({ Board: () => null }));
vi.mock("./LogView", () => ({ LogView: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { DetectedService, ServiceOverride } from "../lib/types";
import { servicePorts } from "../flows/store";
import { activeWorkspace, resetOverride, serviceById, setOverride, startGroup, stopAll, useStore } from "../state/store";
import { GroupView } from "./GroupView";
import { ServiceView } from "./ServiceView";
import { Ticket } from "./Ticket";

let root: Root;
let host: HTMLElement;

const service = (name: string, portHint: number | null = null): DetectedService => ({
  id: `/w/${name}`,
  name,
  path: `/w/${name}`,
  kind: "node",
  framework: null,
  suggestions: [],
  defaultCommand: "npm start",
  venv: null,
  portHint,
});
const ids = (stages?: string[][]) => stages?.map((names) => names.map((n) => `/w/${n}`));

function setup(stages?: string[][], { services = ["db", "auth", "api"], overrides = {} as Record<string, ServiceOverride> } = {}) {
  const group = { id: "g", name: "Shop", serviceIds: services.map((n) => `/w/${n}`), layout: "columns" as const, stages: ids(stages) };
  useStore.setState({
    config: {
      version: 1,
      activeWorkspaceId: "w",
      workspaces: [{ id: "w", root: "/w", name: "w", overrides, manual: [], hidden: [], groups: [group] }],
    },
    detected: [service("db", 5432), service("auth"), service("api", 3000)],
    runtime: {},
    launches: {},
    toasts: [],
  });
}
const render = (view: ReactNode) => act(() => root.render(view));
/** The group's page with its start order open. */
function openOrder(...args: Parameters<typeof setup>) {
  setup(...args);
  render(<GroupView id="g" />);
  press("Start order");
}

const all = <T extends Element>(selector: string) => [...document.querySelectorAll<T>(selector)];
/** By the name a screen reader gives it, else by its text. */
const button = (name: string) => all<HTMLButtonElement>("button").find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name)!;
const field = <T extends HTMLElement = HTMLInputElement>(name: string) => document.querySelector<T>(`[aria-label="${name}"]`)!;
const rule = (name: string) => field<HTMLSelectElement>(`${name} is ready when`);
/** What Enter or Space does on a button: only one that can take focus gets the press. */
function press(name: string) {
  const b = button(name);
  act(() => {
    b.focus();
    expect(document.activeElement).toBe(b);
    b.click();
  });
}
const pick = (name: string, kind: string) =>
  act(() => {
    rule(name).value = kind;
    rule(name).dispatchEvent(new Event("change", { bubbles: true }));
  });
function type(el: HTMLInputElement, text: string) {
  act(() => {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const key = (el: HTMLElement, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
const leave = (el: HTMLElement) => act(() => el.blur());

const stagesNow = () => activeWorkspace()!.groups[0].stages?.map((s) => s.map((id) => id.replace("/w/", "")));
const readyNow = (name: string) => activeWorkspace()!.overrides[`/w/${name}`]?.ready;
/** The order as it reads: "1 db", "2 auth"… */
const listed = () => all('[aria-label="Start order"] li').map((li) => li.querySelector("strong")!.textContent);

beforeEach(() => {
  vi.useFakeTimers();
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
  vi.useRealTimers();
});

describe("start order", () => {
  it("In order gives each service its own stage, in the order they're in", () => {
    openOrder();
    expect(button("Together").getAttribute("aria-pressed")).toBe("true");
    expect(listed()).toEqual(["db", "auth", "api"]);
    press("In order");
    expect(stagesNow()).toEqual([["db"], ["auth"], ["api"]]);
    expect(button("In order").getAttribute("aria-pressed")).toBe("true");
    expect(listed()).toEqual(["1 db", "2 auth", "3 api"]);
  });

  it("Together removes the order, from the settings file too", async () => {
    openOrder([["db"], ["auth", "api"]]);
    press("Together");
    expect(stagesNow()).toBeUndefined();
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(JSON.parse(saved.config).workspaces[0].groups[0]).toEqual({
      id: "g",
      name: "Shop",
      serviceIds: ["/w/db", "/w/auth", "/w/api"],
      layout: "columns",
    });
  });

  it("switching to Together and back keeps an order made by hand", () => {
    openOrder([["api"], ["db", "auth"]]);
    press("In order");
    expect(stagesNow()).toEqual([["api"], ["db", "auth"]]);
    press("Together");
    press("In order");
    expect(stagesNow()).toEqual([["api"], ["db", "auth"]]);
  });

  it("Move up and Move down pass one stage at a time and stop at the ends", () => {
    openOrder([["db"], ["auth"], ["api"]]);
    press("Move api up");
    expect(stagesNow()).toEqual([["db"], ["api"], ["auth"]]);
    // Focus stays put, so the next press needs no searching.
    expect(document.activeElement).toBe(button("Move api up"));
    press("Move api up");
    expect(stagesNow()).toEqual([["api"], ["db"], ["auth"]]);
    expect(button("Move api up").getAttribute("aria-disabled")).toBe("true");
    press("Move api up");
    expect(stagesNow()).toEqual([["api"], ["db"], ["auth"]]);

    press("Move api down");
    expect(document.activeElement).toBe(button("Move api down"));
    press("Move api down");
    expect(stagesNow()).toEqual([["db"], ["auth"], ["api"]]);
    expect(button("Move api down").getAttribute("aria-disabled")).toBe("true");
    press("Move api down");
    expect(stagesNow()).toEqual([["db"], ["auth"], ["api"]]);
  });

  it("Same time as previous joins the stage before, and moving takes it out again", () => {
    openOrder([["db"], ["auth"], ["api"]]);
    expect(button("Start db at the same time as the previous").getAttribute("aria-disabled")).toBe("true");
    press("Start api at the same time as auth");
    expect(stagesNow()).toEqual([["db"], ["auth", "api"]]);
    expect(listed()).toEqual(["1 db", "2 auth", "2 api"]);
    press("Start api at the same time as db");
    expect(stagesNow()).toEqual([["db", "api"], ["auth"]]);

    press("Move api down");
    expect(stagesNow()).toEqual([["db"], ["api"], ["auth"]]);
    press("Start api at the same time as db");
    press("Move api up");
    expect(stagesNow()).toEqual([["api"], ["db"], ["auth"]]);
  });

  it("says where a service went, for those who can't see it move", () => {
    openOrder([["db"], ["auth"], ["api"]]);
    press("Move api up");
    expect(all('[role="status"]').map((s) => s.textContent)).toContain("api is now 2 of 3");
  });

  it("a service dragged onto another goes before or after it", () => {
    openOrder([["db"], ["auth"], ["api"]]);
    const card = (name: string) => all("li").find((li) => li.textContent?.includes(name))!;
    const drag = (from: string, to: string) => {
      const fire = (el: Element, event: string) => act(() => void el.dispatchEvent(new Event(event, { bubbles: true, cancelable: true })));
      fire(card(from).querySelector("[draggable]")!, "dragstart");
      fire(card(to), "dragover");
      fire(card(to), "drop");
      fire(card(from).querySelector("[draggable]")!, "dragend");
    };
    drag("api", "db");
    expect(stagesNow()).toEqual([["api"], ["db"], ["auth"]]);
    drag("api", "auth");
    expect(stagesNow()).toEqual([["db"], ["auth"], ["api"]]);
    drag("api", "api");
    expect(stagesNow()).toEqual([["db"], ["auth"], ["api"]]);

    press("Start api at the same time as auth");
    drag("api", "auth");
    expect(stagesNow()).toEqual([["db"], ["auth", "api"]]);
    drag("db", "auth");
    expect(stagesNow()).toEqual([["auth", "api"], ["db"]]);
  });

  it("leaves out services that are gone, and shows new ones in the last stage", () => {
    openOrder([["db"], ["gone"], ["auth"]], { services: ["db", "gone", "auth", "api"] });
    expect(listed()).toEqual(["1 db", "2 auth", "2 api"]);
  });

  it("an empty group has nothing to order", () => {
    openOrder(undefined, { services: [] });
    expect(document.querySelector("aside")!.textContent).toContain("Add services to this group first");
    expect(button("In order")).toBeUndefined();
  });

  it("says that a start under way keeps its order and rules", async () => {
    openOrder([["db"], ["auth"], ["api"]]);
    const note = "The start under way keeps the order and rules it began with.";
    expect(host.textContent).not.toContain(note);
    await act(async () => void startGroup("g"));
    expect(host.textContent).toContain(note);
  });

  it("takes focus when it opens and gives it back when it closes", () => {
    openOrder([["db"], ["auth"]]);
    expect(document.activeElement).toBe(button("In order"));
    expect(button("Start order").getAttribute("aria-pressed")).toBe("true");
    press("Close start order");
    expect(document.querySelector('aside[aria-label="Start order"]')).toBeNull();
    expect(document.activeElement).toBe(button("Start order"));
  });
});

describe("ready when", () => {
  it("a rule set in the group is the one on the service's page, and back", () => {
    openOrder([["db"], ["auth"], ["api"]]);
    pick("auth", "log");
    type(field("Text in auth's log"), "Listening ");
    leave(field("Text in auth's log"));
    expect(readyNow("auth")).toEqual({ kind: "log", text: "Listening" });

    render(<ServiceView id="/w/auth" />);
    press("Command & settings");
    expect(rule("auth").value).toBe("log");
    expect(field("Text in auth's log").value).toBe("Listening");
    pick("auth", "exit");
    expect(readyNow("auth")).toEqual({ kind: "exit" });

    render(<GroupView id="g" />);
    press("Start order");
    expect(rule("auth").value).toBe("exit");
    expect(rule("db").value).toBe("auto");
  });

  it("says what automatic goes by", () => {
    openOrder();
    const row = (name: string) => rule(name).closest("li")!.textContent;
    expect(row("db")).toContain("port 5432");
    expect(row("auth")).toContain("up for 2 s");
    act(() => useStore.setState({ runtime: { "/w/auth": { status: "running", port: 4100 } } }));
    expect(row("auth")).toContain("port 4100");
    act(() => setOverride("/w/auth", { command: "docker compose up" }));
    expect(row("auth")).toContain("containers running");
  });

  it.each<[string, ServiceOverride, number]>([
    ["its .env", {}, 3000],
    ["its .env rather than where it was last", { lastPort: 3200 }, 3000],
    ["its command", { command: "npm start -- --port 3100" }, 3100],
    ["its variables", { env: [["PORT", "3100"]] }, 3100],
    ["its command rather than its variables", { command: "npm start -- --port 3100", env: [["PORT", "3300"]], lastPort: 3200 }, 3100],
  ])("expects a stopped service on the port in %s, as its ticket and {{service}} do", (_, api, port) => {
    openOrder(undefined, { overrides: { "/w/api": api } });
    expect(rule("api").closest("li")!.textContent).toContain(`port ${port}`);
    const service = serviceById("/w/api")!;
    render(<Ticket service={service} />);
    expect(host.textContent).toContain(`:${port}`);
    expect(servicePorts().urls.api).toBe(`http://localhost:${port}`);
  });

  it("a port starts from the one Auxin expects, and must be a real one", () => {
    openOrder();
    pick("api", "port");
    expect(readyNow("api")).toEqual({ kind: "port", port: 3000 });
    const port = field("api's port");
    for (const bad of ["", "70000", "0", "80.5", "abc"]) {
      type(port, bad);
      leave(port);
      expect(readyNow("api")).toEqual({ kind: "port", port: 3000 });
      expect(host.textContent).toContain("Not saved yet: enter a port from 1 to 65535.");
      expect(port.getAttribute("aria-invalid")).toBe("true");
      expect(document.getElementById(port.getAttribute("aria-describedby")!)?.textContent).toContain("Not saved yet");
    }
    type(port, "3100");
    key(port, "Enter");
    expect(readyNow("api")).toEqual({ kind: "port", port: 3100 });
    expect(host.textContent).not.toContain("Not saved yet");
    expect(port.getAttribute("aria-invalid")).toBe("false");
  });

  it("keeps the old rule until the new one is complete, and Esc goes back to it", () => {
    openOrder(undefined, { overrides: { "/w/auth": { ready: { kind: "delay", ms: 1500 } } } });
    expect(field("Seconds to wait for auth").value).toBe("1.5");
    pick("auth", "log");
    const text = field("Text in auth's log");
    leave(text);
    expect(host.textContent).toContain("Not saved yet: enter the text to look for.");
    expect(readyNow("auth")).toEqual({ kind: "delay", ms: 1500 });
    key(text, "Escape");
    expect(rule("auth").value).toBe("delay");
    expect(field("Seconds to wait for auth").value).toBe("1.5");
    pick("auth", "port");
    expect(field("auth's port").value).toBe("");
    expect(readyNow("auth")).toEqual({ kind: "delay", ms: 1500 });
  });

  it("a delay is given in seconds", () => {
    openOrder();
    pick("auth", "delay");
    expect(readyNow("auth")).toEqual({ kind: "delay", ms: 5000 });
    const seconds = field("Seconds to wait for auth");
    type(seconds, "0.5");
    leave(seconds);
    expect(readyNow("auth")).toEqual({ kind: "delay", ms: 500 });
    for (const bad of ["", "-1", "1e999", "soon"]) {
      type(seconds, bad);
      leave(seconds);
      expect(readyNow("auth")).toEqual({ kind: "delay", ms: 500 });
      expect(host.textContent).toContain("Not saved yet: enter a number of seconds.");
    }
  });

  it("back to automatic leaves nothing to reset, and a reset shows automatic again", () => {
    setup(undefined, { overrides: { "/w/auth": { ready: { kind: "exit" } } } });
    render(<ServiceView id="/w/auth" />);
    press("Command & settings");
    expect(button("Reset to detected")).toBeDefined();
    act(() => resetOverride("/w/auth"));
    expect(rule("auth").value).toBe("auto");

    pick("auth", "exit");
    pick("auth", "auto");
    expect(readyNow("auth")).toBeUndefined();
    expect(button("Reset to detected")).toBeUndefined();
  });

  it("a rule doesn't ask for a restart of a running service", () => {
    setup();
    useStore.setState({ runtime: { "/w/auth": { status: "running" } } });
    render(<ServiceView id="/w/auth" />);
    press("Command & settings");
    pick("auth", "exit");
    expect(host.textContent).not.toContain("Changes apply the next time the service starts");
  });
});
