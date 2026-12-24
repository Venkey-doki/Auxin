// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({ api: { saveConfig: vi.fn(async () => undefined) } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { newFlow } from "../flows/model";
import { useFlows } from "../flows/store";
import type { DetectedService, View } from "../lib/types";
import { useStore } from "../state/store";
import { Sidebar } from "./Sidebar";

let root: Root;
let host: HTMLElement;
/** What a screen reader calls current, with what is current about it. */
const current = () => [...document.querySelectorAll("[aria-current]")].map((el) => [el.getAttribute("aria-current"), el.textContent]);

beforeEach(() => {
  const workspace = (id: string) => ({ id, root: `/${id}`, name: id, overrides: {}, manual: [], hidden: [], groups: [] });
  const group = (id: string) => ({ id, name: `group ${id}`, serviceIds: [], layout: "columns" as const });
  const service = (name: string) =>
    ({ id: `/w/${name}`, name, path: `/w/${name}`, kind: "node", suggestions: [], defaultCommand: "x" }) as unknown as DetectedService;
  useStore.setState({
    config: { version: 1, activeWorkspaceId: "w", workspaces: [{ ...workspace("w"), groups: [group("1"), group("2")] }, workspace("other")] },
    detected: [service("api"), service("worker")],
    runtime: {},
    view: { type: "overview" },
  });
  useFlows.setState({ root: "/w", flows: Object.fromEntries(["one", "two"].map((name) => [name, newFlow(name, name)])) });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root.render(<Sidebar />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it.each<[View, string]>([
  [{ type: "overview" }, "Running now"],
  [{ type: "map" }, "Map"],
  [{ type: "traces" }, "Traces"],
  [{ type: "flow", id: "two" }, "two0"],
  [{ type: "group", id: "2" }, "group 20"],
  [{ type: "service", id: "/w/worker" }, "worker"],
])("says which entry is the current page: %o", (view, entry) => {
  act(() => useStore.setState({ view }));
  expect(current()).toEqual([["page", entry]]);
});

it("says which workspace is open", () => {
  act(() => host.querySelector<HTMLElement>('[aria-haspopup="menu"]')!.click());
  expect(document.querySelector('[role="menu"]')!.textContent).toContain("other");
  expect(current()).toEqual([
    ["page", "Running now"],
    ["true", "w/w"],
  ]);
});
