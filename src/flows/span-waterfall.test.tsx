// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { Span } from "../lib/api";
import strands from "./fixtures/ai/strands-1.json";
import { SpanWaterfall } from "./SpanWaterfall";

const span = (p: Partial<Span> = {}): Span => ({
  traceId: "a".repeat(32),
  spanId: "s1",
  parentSpanId: null,
  name: "charge card",
  kind: "internal",
  service: "billing",
  startMs: 1000,
  durationMs: 20,
  status: "error",
  statusMessage: null,
  attributes: [["customer.tier", "gold"]],
  links: [],
  ...p,
});
const STACK = "CardError: declined\n    at pay (/app/pay.js:4:9)";

describe("an opened span", () => {
  let root: Root;
  let host: HTMLElement;
  const open = (s: Span) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<SpanWaterfall spans={[s]} />));
    press(s.name);
  };
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });
  const buttons = (label: string) => [...host.querySelectorAll("button")].filter((b) => b.textContent?.startsWith(label));
  const press = (label: string, n = 0) => act(() => buttons(label)[n].click());
  const text = () => host.textContent ?? "";

  it("tells what happened in it and when, with the stack trace one click away", () => {
    open(
      span({
        events: [
          { name: "retrying", timeMs: 1004, attributes: [["attempt", "2"]] },
          {
            name: "exception",
            timeMs: 1015,
            attributes: [
              ["exception.message", "card declined"],
              ["exception.stacktrace", STACK],
            ],
          },
        ],
      }),
    );
    expect(text()).toMatch(/customer\.tier.*gold.*retrying.*4ms.*attempt.*2.*exception.*15ms.*exception\.message.*card declined/);
    expect(text()).not.toContain("pay.js");
    press("Stack trace");
    expect(host.querySelector("pre")!.textContent).toBe(STACK);
  });

  it("leaves out a time that the event doesn't have", () => {
    open(span({ events: [{ name: "retrying", timeMs: 0, attributes: [] }] }));
    expect(text()).toContain("retrying");
    expect(text()).not.toMatch(/retrying.*ms/);
  });

  it("keeps a prompt or an answer in its events hidden until it's opened", () => {
    open((strands as unknown as Span[]).find((s) => s.name.startsWith("invoke_agent"))!);
    expect(text()).toContain("gen_ai.user.message");
    expect(text()).not.toContain("order 42");
    for (const b of buttons("Hidden text")) act(() => b.click());
    expect(text()).toContain("Where is order 42?");
  });
});
