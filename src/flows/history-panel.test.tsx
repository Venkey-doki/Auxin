// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({ files: {} as Record<string, unknown> }));
vi.mock("../lib/api", () => ({
  api: {
    auxinListDir: vi.fn(async () => Object.keys(disk.files)),
    auxinRead: vi.fn(async (_root: string, path: string) => JSON.stringify(disk.files[path.split("/").pop()!])),
    saveConfig: vi.fn(async () => undefined),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { HistoryPanel } from "./HistoryPanel";
import type { RunRecord } from "./runner";
import { useFlows } from "./store";

type Step = RunRecord["steps"][number];
const record = (runId: string, step: Partial<Step>): RunRecord => ({
  version: 2,
  flow: "F",
  runId,
  env: "local",
  startedAt: "2026-12-23T10:00:00.000Z",
  finishedAt: "2026-12-23T10:00:01.000Z",
  status: "passed",
  steps: [
    {
      id: "a",
      name: "Create user",
      method: "POST",
      url: "/users",
      state: "passed",
      status: 201,
      ms: 40,
      checks: [],
      extracted: [],
      hops: [{ alias: "gw", ms: 40, ok: true }],
      ...step,
    },
  ],
});

let root: Root;
let host: HTMLElement;
const text = () => host.textContent ?? "";
const button = (name: RegExp) => [...host.querySelectorAll("button")].find((b) => name.test(b.textContent));
const click = (b: HTMLElement | undefined) => act(() => b!.click());
const rows = () =>
  [...host.querySelectorAll('[aria-label="Journey"] li')].map((li) => `${li.querySelector("[aria-label]")!.getAttribute("aria-label")}: ${li.textContent}`);
async function openRun(...records: RunRecord[]) {
  disk.files = Object.fromEntries(records.map((r, i) => [`${i}.json`, r]));
  await act(async () => root.render(<HistoryPanel path="flows/f.flow.json" onClose={() => undefined} />));
  click(button(/passed · env local/));
}

beforeEach(() => {
  useFlows.setState({ root: "/w", runs: {} });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("a request's journey in run history", () => {
  it("opens to what happened, where, how long it took and what failed", async () => {
    await openRun(
      record("r1", {
        journey: [
          { service: "gw", kind: "received", text: "received POST /users", ms: 40, ok: true },
          { service: "gw", kind: "cache", text: "stored user:42 in redis", ms: 1, ok: false },
          { service: "gw", kind: "wait", text: 'waited 340 ms in "emails"', ms: 340, ok: true },
          { service: "worker", kind: "work", text: "resize", ms: null, ok: true },
          { service: "gw", kind: "wait", text: "nobody seen picking it up yet", ms: null, ok: true },
        ],
      }),
    );
    expect(rows()).toEqual([]);
    click(button(/^\s*Journey · 5 steps/));
    expect(rows()).toEqual([
      "Done: gw received POST /users40ms",
      "Failed: gw stored user:42 in redis · failed1ms",
      'Done: gw waited 340 ms in "emails"',
      "Not finished: worker resizenot finished",
      "Not finished: gw nobody seen picking it up yet",
    ]);
  });

  it("says when steps were left out", async () => {
    const line = { service: "gw", kind: "work" as const, text: "tick", ms: 1, ok: true };
    await openRun(record("r1", { journey: Array.from({ length: 500 }, () => line) }));
    click(button(/Journey · first 500 steps/));
    expect(rows()).toHaveLength(500);
  });

  it("isn't offered for runs saved before there was one, which open as before", async () => {
    await openRun(
      record("r1", {
        hops: [
          { alias: "gw", ms: 40, ok: true },
          { alias: "worker", ms: 5, ok: false },
        ],
      }),
    );
    expect(text()).toContain("Create user201");
    expect(text()).toContain("gw → worker ⚠");
    expect(button(/Journey/)).toBeUndefined();
  });
});
