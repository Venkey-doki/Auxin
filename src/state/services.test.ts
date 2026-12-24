// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import type { DetectedService } from "../lib/types";

const rust = vi.hoisted(() => ({ detected: [] as unknown[] }));
vi.mock("../lib/api", () => ({ api: { scanWorkspace: vi.fn(async () => rust.detected), saveConfig: vi.fn(async () => undefined) } }));

import { rescan, selectServices, useStore } from "./store";

const found = (path: string) =>
  ({ id: path, name: path.split("/").pop()!, path, kind: "node", suggestions: [], defaultCommand: "npm run dev" }) as unknown as DetectedService;
const shown = () => selectServices(useStore.getState()).map((s) => ({ path: s.path, command: s.command, manual: s.manual }));

beforeEach(() => {
  const workspace = {
    id: "w",
    root: "/w",
    name: "w",
    overrides: {},
    manual: [{ id: "/w/orders", name: "orders", path: "/w/orders" }],
    hidden: ["/w/legacy"],
    groups: [],
  };
  useStore.setState({ config: { version: 1, activeWorkspaceId: "w", workspaces: [workspace] }, detected: [], runtime: {} });
});

it("shows a service once that you added and a scan finds too, and keeps the ones you hid hidden", async () => {
  // The scan misses the one you added.
  rust.detected = [found("/w")];
  await rescan();
  expect(shown().map((s) => s.path)).toEqual(["/w", "/w/orders"]);

  rust.detected = ["/w", "/w/api", "/w/legacy", "/w/orders"].map(found);
  await rescan();
  expect(shown()).toEqual([
    { path: "/w", command: "npm run dev", manual: false },
    { path: "/w/api", command: "npm run dev", manual: false },
    { path: "/w/orders", command: "npm run dev", manual: true },
  ]);
});
