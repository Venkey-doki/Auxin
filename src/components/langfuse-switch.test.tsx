// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({ api: { saveConfig: vi.fn(async () => undefined) } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { OtelStatus } from "../lib/api";
import type { DetectedService } from "../lib/types";
import { activeWorkspace, useStore } from "../state/store";
import { ServiceView } from "./ServiceView";

let root: Root;
let host: HTMLElement;

function mount(detected: Partial<DetectedService>, otel: Partial<OtelStatus> = {}) {
  // Without a command, the view opens on its settings.
  const service: DetectedService = {
    id: "planner",
    name: "planner",
    path: "/w/planner",
    kind: "python",
    framework: null,
    suggestions: [],
    defaultCommand: null,
    venv: null,
    portHint: null,
    ...detected,
  };
  useStore.setState({
    detected: [service],
    config: {
      version: 1,
      activeWorkspaceId: "w",
      workspaces: [{ id: "w", root: "/w", name: "w", overrides: {}, manual: [], hidden: [], groups: [] }],
    },
    runtime: {},
    otel: { port: 4318, fallback: false, error: null, spans: 0, ...otel },
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<ServiceView id="planner" />));
}
const section = () => [...host.querySelectorAll("section")].find((s) => s.textContent?.includes("Langfuse"));
const toggle = () => host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Receive Langfuse traces in Auxin"]');

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("Langfuse setting", () => {
  it("is off at first, and remembers being switched on and off", () => {
    mount({ langfuse: true });
    expect(toggle()!.getAttribute("aria-checked")).toBe("false");
    expect(section()!.textContent).toContain("http://127.0.0.1:4318");

    act(() => toggle()!.click());
    expect(toggle()!.getAttribute("aria-checked")).toBe("true");
    expect(activeWorkspace()!.overrides.planner.langfuse).toBe("receive");

    act(() => toggle()!.click());
    expect(toggle()!.getAttribute("aria-checked")).toBe("false");
    expect(activeWorkspace()!.overrides.planner.langfuse).toBeUndefined();
  });

  it("offers no switch to a service with its own Langfuse settings, and says why", () => {
    mount({ langfuse: true, langfuseKeys: true });
    expect(toggle()).toBeNull();
    expect(section()!.textContent).toContain("Auxin leaves it alone");
  });

  it("says when the receiver isn't running", () => {
    mount({ langfuse: true }, { port: null, error: "OTLP receiver is off: port in use" });
    expect(section()!.textContent).toContain("OTLP receiver is off: port in use");
  });

  it("isn't shown for a service without the SDK", () => {
    mount({});
    expect(section()).toBeUndefined();
  });
});
