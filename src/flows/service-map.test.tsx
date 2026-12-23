// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({ api: { saveConfig: vi.fn(async () => undefined) } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { DetectedService } from "../lib/types";
import { useStore } from "../state/store";
import { blankStep, newFlow, type FlowDoc } from "./model";
import type { StepOutcome } from "./runner";
import { ServiceMap } from "./ServiceMap";
import { rk, useFlows } from "./store";
import type { Hop, TraceResult } from "./trace";

const doc: FlowDoc = {
  ...newFlow("flows/f.flow.json", "F"),
  steps: [{ ...blankStep(1), id: "a" }],
  services: ["gw", "worker"].map((name) => ({ ref: name, alias: name })),
};
const hop = (alias: string, ms: number, ok = true): Hop => ({ service: `/w/${alias}`, alias, ms, ok, approx: false });
const detected = (name: string) =>
  ({ id: `/w/${name}`, name, path: `/w/${name}`, kind: "node", suggestions: [], defaultCommand: "x" }) as unknown as DetectedService;

let root: Root;
let host: HTMLElement;
/** What a send's trace says now; no hops while it has none. */
const show = (reqId: string, ...hops: Hop[]) => {
  const trace: TraceResult = { lines: [], nearby: [], hops, matchedBy: [], unavailable: [], traffic: [], source: "otel" };
  const out = { state: "passed", reqId, trace: hops.length ? trace : undefined } as StepOutcome;
  act(() => useFlows.setState({ responses: { [rk(doc.path, "a")]: out } }));
};
const marks = () =>
  [...host.querySelectorAll('[aria-label="Passed"], [aria-label="Failed"], [aria-label="In progress"]')]
    .map((m) => `${m.parentElement!.querySelector(".truncate")!.textContent}: ${m.getAttribute("aria-label")}`)
    .join(", ");
/** Each different picture the map shows from now on; by default until nothing moves any more. */
function play(ms = 3000) {
  const seen = [marks()];
  // In small steps, because each one lets React draw and set its next timer.
  for (let t = 0; t < ms; t += 20) {
    act(() => vi.advanceTimersByTime(20));
    if (marks() !== seen[seen.length - 1]) seen.push(marks());
  }
  return seen;
}

beforeEach(() => {
  vi.useFakeTimers();
  useStore.setState({
    config: { version: 1, activeWorkspaceId: "w", workspaces: [{ id: "w", root: "/w", name: "w", overrides: {}, manual: [], hidden: [], groups: [] }] },
    detected: [detected("gw"), detected("worker")],
    runtime: {},
  });
  useFlows.setState({ root: "/w", loaded: true, flows: { [doc.path]: doc }, responses: {}, runs: {} });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<ServiceMap doc={doc} openId="a" height={280} setHeight={() => undefined} />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("a request's path on the map", () => {
  it("lights up service by service, and again for the next send", () => {
    show("r1", hop("gw", 40), hop("worker", 30, false));
    const path = ["gw: In progress", "gw: Passed", "gw: Passed, worker: In progress", "gw: Passed, worker: Failed"];
    expect(play()).toEqual(path);
    show("r2");
    expect(marks()).toBe("");
    show("r2", hop("gw", 40), hop("worker", 30, false));
    expect(play()).toEqual(path);
  });

  it("isn't played again when late spans change a time or a result", () => {
    show("r1", hop("gw", 40), hop("worker", 5));
    play();
    show("r1", hop("gw", 40), hop("worker", 3000));
    expect(play()).toEqual(["gw: Passed, worker: Passed"]);
    expect(host.textContent).toContain("3.00s");
    show("r1", hop("gw", 40), hop("worker", 3000, false));
    expect(play()).toEqual(["gw: Passed, worker: Failed"]);
  });

  it("goes on from where it is when spans come while it plays", () => {
    show("r1", hop("gw", 40), hop("worker", 5));
    play(400);
    show("r1", hop("gw", 45), hop("worker", 3000));
    expect(play()).toEqual(["gw: Passed, worker: In progress", "gw: Passed, worker: Passed"]);
  });

  it("plays only the service that is new, also when it comes first on the path", () => {
    // The first service's own span ends last, so it can arrive after the others.
    show("r1", hop("worker", 5));
    play();
    show("r1", hop("gw", 40), hop("worker", 5));
    expect(play()).toEqual(["worker: Passed", "gw: In progress, worker: Passed", "gw: Passed, worker: Passed"]);
  });
});
