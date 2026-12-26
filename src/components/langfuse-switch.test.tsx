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
import readme from "../../README.md?raw";
import { AREAS } from "../../website/src/lib/features";
import docs from "../../website/src/content/docs/agents-and-models.tsx?raw";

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
const toggle = () => section()?.querySelector<HTMLButtonElement>('[role="switch"]') ?? null;

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("Langfuse setting", () => {
  it("is off at first, and remembers being switched on and off", () => {
    mount({ langfuse: true });
    expect(toggle()!.getAttribute("aria-label")).toBe("Receive Langfuse traces in Auxin");
    expect(toggle()!.getAttribute("aria-checked")).toBe("false");
    expect(section()!.textContent).toContain("http://127.0.0.1:4318");

    act(() => toggle()!.click());
    expect(toggle()!.getAttribute("aria-checked")).toBe("true");
    expect(activeWorkspace()!.overrides.planner.langfuse).toBe("receive");

    act(() => toggle()!.click());
    expect(toggle()!.getAttribute("aria-checked")).toBe("false");
    expect(activeWorkspace()!.overrides.planner.langfuse).toBeUndefined();
  });

  it("offers to pass on the traces of a service with its own Langfuse, off at first, naming where they go", () => {
    mount({ langfuse: true, langfuseKeys: true, langfuseUrls: [["LANGFUSE_BASE_URL", "https://user:hunter2@langfuse.example/"]] });
    expect(section()!.textContent).toContain("Also show this service's Langfuse traces in Auxin");
    expect(section()!.textContent).toContain("They still go to https://langfuse.example.");
    expect(host.innerHTML).not.toContain("hunter2");
    expect(toggle()!.getAttribute("aria-checked")).toBe("false");
    expect(toggle()!.getAttribute("aria-label")).toBe("Also show this service's Langfuse traces in Auxin");

    act(() => toggle()!.click());
    expect(toggle()!.getAttribute("aria-checked")).toBe("true");
    expect(activeWorkspace()!.overrides.planner.langfuse).toBe("proxy");

    act(() => toggle()!.click());
    expect(toggle()!.getAttribute("aria-checked")).toBe("false");
    expect(activeWorkspace()!.overrides.planner.langfuse).toBeUndefined();
  });

  it("offers no switch when the service's Langfuse address can't be used, and says why", () => {
    mount({ langfuse: true, langfuseKeys: true, langfuseUrls: [["LANGFUSE_BASE_URL", "langfuse.example"]] });
    expect(toggle()).toBeNull();
    expect(section()!.textContent).toContain("doesn't start with http:// or https://");
  });

  it("says when the receiver isn't running", () => {
    mount({ langfuse: true }, { port: null, error: "OTLP receiver is off: port in use" });
    expect(section()!.textContent).toContain("OTLP receiver is off: port in use");
  });

  it("isn't shown for a service without the SDK", () => {
    mount({});
    expect(section()).toBeUndefined();
  });

  // A service gets one of two switches, so its reader has to be told which one to look for.
  it.each([
    ["without", {}],
    ["with", { langfuseKeys: true }],
  ])("goes by the same name on the website, and needs the same SDK there, for a service %s keys", (_, keys) => {
    mount({ langfuse: true, ...keys });
    const label = toggle()!.getAttribute("aria-label")!;
    const needs = /Needs (the Python SDK .+)\./.exec(section()!.textContent)![1];
    const plain = (text: string) => text.replace(/<\/?(?:B|Code|P)>|`|\{" "\}/g, "").replace(/\s+/g, " ");

    expect(plain(docs)).toContain(label);
    expect(plain(docs)).toContain(needs);
    expect(plain(readme)).toContain(needs);
    const feature = AREAS.flatMap((a) => a.groups.flatMap((g) => g.items)).find((f) => f.token === label);
    expect(feature?.body).toContain(needs);
  });
});
