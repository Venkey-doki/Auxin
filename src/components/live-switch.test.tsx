// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({ api: { saveConfig: vi.fn(async () => undefined), start: vi.fn(async () => 1), langfuseProxy: vi.fn(async () => 50123) } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { api } from "../lib/api";
import type { DetectedService, ServiceOverride } from "../lib/types";
import { activeWorkspace, startService, useStore } from "../state/store";
import { ServiceView } from "./ServiceView";

let root: Root;
let host: HTMLElement;

beforeEach(() => vi.mocked(api.start).mockClear());
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function mount(detected: Partial<DetectedService>, override: ServiceOverride = {}) {
  const service: DetectedService = {
    id: "api",
    name: "api",
    path: "/w/api",
    kind: "node",
    framework: null,
    suggestions: [],
    defaultCommand: null,
    venv: null,
    portHint: null,
    otel: true,
    ...detected,
  };
  useStore.setState({
    detected: [service],
    config: {
      version: 1,
      activeWorkspaceId: "w",
      workspaces: [{ id: "w", root: "/w", name: "w", overrides: { api: override }, manual: [], hidden: [], groups: [] }],
    },
    runtime: {},
    otel: { port: 4318, fallback: false, error: null, spans: 0 },
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  // Without a command, the view opens on its settings.
  act(() => root.render(<ServiceView id="api" />));
}

const toggle = () => host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Show steps while they run"]');

/** Whether the service, given a command, is started with the helper. */
async function startedWithHelper() {
  useStore.setState((s) => ({ detected: s.detected.map((d) => ({ ...d, defaultCommand: "npm start" })), runtime: {} }));
  await startService("api");
  return vi.mocked(api.start).mock.lastCall![0].liveHelper;
}

describe("Show steps while they run", () => {
  it("is off until switched on, and applies from the next start", async () => {
    mount({});
    expect(toggle()!.getAttribute("aria-checked")).toBe("false");
    expect(toggle()!.closest("section")!.textContent).toContain("Adds a small Auxin file to this service when it starts. Your code isn't changed.");

    act(() => toggle()!.click());
    expect(toggle()!.getAttribute("aria-checked")).toBe("true");
    expect(activeWorkspace()!.overrides.api.live).toBe(true);

    act(() => toggle()!.click());
    expect(toggle()!.getAttribute("aria-checked")).toBe("false");
    expect(activeWorkspace()!.overrides.api.live).toBeUndefined();
  });

  it("starts the service with the helper only when it is on", async () => {
    mount({});
    expect(await act(startedWithHelper)).toBe(false);
    act(() => root.unmount());
    host.remove();
    mount({}, { live: true });
    expect(await act(startedWithHelper)).toBe(true);
  });

  it("needs the service's spans to come to Auxin, whose ends would be missing otherwise", async () => {
    mount({}, { live: true, otel: false });
    expect(toggle()).toBeNull();
    expect(await act(startedWithHelper)).toBe(false);
  });

  it.each([
    ["receives its Langfuse traces", { langfuse: true }, { langfuse: "receive" }],
    ["passes its Langfuse traces on", { langfuse: true, langfuseKeys: true }, { langfuse: "proxy" }],
  ] as const)("also works when Auxin %s", async (_, detected, override) => {
    mount({ otel: false, ...detected }, { live: true, ...override });
    expect(toggle()!.getAttribute("aria-checked")).toBe("true");
    expect(await act(startedWithHelper)).toBe(true);
  });

  it.each([
    ["python", false],
    ["go", false],
    ["docker", false],
    ["procfile", true],
    ["make", true],
    ["custom", true],
  ])("for a %s service, offered: %s", async (kind, offered) => {
    mount({ kind }, { live: true });
    expect(!!toggle()).toBe(offered);
    expect(await act(startedWithHelper)).toBe(offered);
  });
});
