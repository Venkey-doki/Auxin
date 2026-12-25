// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { Span } from "../lib/api";
import type { AiInfo } from "./ai";
import { AiDetail, tokensIn, usageOf } from "./AiDetail";
import aiSdk4 from "./fixtures/ai/ai-sdk-4.json";
import aiSdk6 from "./fixtures/ai/ai-sdk-6.json";
import aiSdk7 from "./fixtures/ai/ai-sdk-7.json";
import langfuse from "./fixtures/ai/langfuse-5.json";
import { buildJourney, type JourneyStep } from "./journey";

const step = (ai?: AiInfo, p: Partial<JourneyStep> = {}): JourneyStep => ({
  id: "t:s",
  parentId: null,
  depth: 0,
  kind: ai?.role === "agent" ? "agent" : ai?.role === "tool" ? "tool" : ai ? "model" : "work",
  service: "assistant",
  text: "",
  ai,
  startMs: 0,
  endMs: 1,
  state: "ok",
  count: 1,
  spans: [],
  ...p,
});
const asked = (p: Partial<AiInfo> = {}, s: Partial<JourneyStep> = {}) => step({ role: "model", ...p }, s);

describe("what the models took", () => {
  it("adds up the model calls only, because an agent's own counts repeat them", () => {
    const steps = buildJourney(aiSdk7 as unknown as Span[], []);
    // The agent itself reports 2,820 in and 334 out: the same tokens as its two calls.
    expect(steps[0].ai).toMatchObject({ role: "agent", inputTokens: 2820, outputTokens: 334 });
    expect(usageOf(steps)).toBe("3,162 tokens");
    expect(usageOf([steps[0]])).toBe("");
    expect(tokensIn(steps)).toBe("3,162 tokens");
    for (const older of [aiSdk4, aiSdk6]) expect(usageOf(buildJourney(older as unknown as Span[], []))).toBe("3,162 tokens");
  });

  it("shows nothing for what nobody reported, instead of 0", () => {
    expect(usageOf([])).toBe("");
    expect(usageOf([step(), asked(), asked({}, { state: "error" })])).toBe("");
    expect(usageOf([asked({ costUsd: 0.5 })])).toBe("$0.50");
    expect(usageOf([asked({ inputTokens: 5 })])).toBe("5 tokens");
    // Reported as 0, by a model on this machine for example.
    expect(usageOf([asked({ inputTokens: 0, outputTokens: 0, costUsd: 0 })])).toBe("0 tokens · $0.00");
    expect(usageOf([asked({ outputTokens: 1 })])).toBe("1 token");
  });

  it("says that it was more when a finished call left its part out", () => {
    // Langfuse knows the price of both chats, but not of the embedding.
    expect(usageOf(buildJourney(langfuse as unknown as Span[], []))).toBe("3,162 tokens · $0.0104+");
    const known = asked({ inputTokens: 10, outputTokens: 5, costUsd: 0.25 });
    expect(usageOf([known, asked()])).toBe("15+ tokens · $0.25+");
    // One that failed took nothing worth waiting for, and one that runs will still say.
    expect(usageOf([known, asked({}, { state: "error" }), asked({}, { state: "running", endMs: null })])).toBe("15 tokens · $0.25");
  });

  it("rounds a cost to what can be read", () => {
    const cost = (costUsd: number) => usageOf([asked({ costUsd })]);
    expect([0.1 + 0.2, 0.0061999999999, 1234.567, 0.00001, 2].map(cost)).toEqual(["$0.30", "$0.0062", "$1,234.57", "<$0.0001", "$2.00"]);
  });
});

describe("an opened AI step", () => {
  let root: Root;
  let host: HTMLElement;
  const show = (s: JourneyStep, under: JourneyStep[] = []) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<AiDetail step={s} under={under} />));
  };
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });
  const text = () => host.textContent ?? "";
  const facts = () => Object.fromEntries([...host.querySelectorAll("dt")].map((t) => [t.textContent, t.nextElementSibling!.textContent]));
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.startsWith(label))!;
  const press = (label: string) => act(() => button(label).click());

  it("says what the SDK reported", () => {
    show(
      asked({
        name: "plan",
        model: "gpt-4o",
        provider: "openai",
        inputTokens: 1240,
        outputTokens: 310,
        costUsd: 0.00620001,
        finishReason: "tool_calls",
        conversationId: "chat-7",
      }),
    );
    expect(facts()).toEqual({
      Name: "plan",
      Model: "gpt-4o",
      Provider: "openai",
      Tokens: "1,240 in · 310 out",
      Cost: "$0.0062",
      "Stopped because": "tool_calls",
      Conversation: "chat-7",
    });
  });

  it("adds up an agent's calls, or shows its own numbers when the calls aren't known", () => {
    const agent = step({ role: "agent", name: "planner", inputTokens: 100, outputTokens: 20, costUsd: 0.5 });
    show(agent, [asked({ inputTokens: 100, outputTokens: 19, costUsd: 0.25 }), step({ role: "tool" })]);
    expect(facts()).toEqual({ "Model calls": "119 tokens · $0.25" });
    act(() => root.render(<AiDetail step={agent} under={[]} />));
    expect(facts()).toEqual({ Tokens: "100 in · 20 out", Cost: "$0.50" });
  });

  it("leaves out what it didn't, instead of showing 0", () => {
    show(asked({ model: "gpt-4o" }));
    expect(facts()).toEqual({ Model: "gpt-4o" });
    expect(text()).not.toMatch(/\b0\b|\$|undefined/);
  });

  it("keeps the prompt and the answer hidden until each is opened", () => {
    show(asked({ input: "Where is order 42?", output: "On its way." }));
    expect(text()).not.toContain("order 42");
    expect(text()).not.toContain("On its way");
    expect(button("Prompt").textContent).toContain("18 characters");
    expect(button("Prompt").getAttribute("aria-expanded")).toBe("false");
    press("Prompt");
    expect(button("Prompt").getAttribute("aria-expanded")).toBe("true");
    expect(text()).toContain("Where is order 42?");
    expect(text()).not.toContain("On its way");
    press("Answer");
    expect(text()).toContain("On its way.");
    press("Prompt");
    expect(text()).not.toContain("order 42");
  });

  it("shows a text as it came, also when it was cut or has hidden parts", () => {
    const cut = '[{"role":"user","token":••••••,"content":"line one\\nline two <b>… (cut at 16 KB)';
    show(asked({ input: cut, output: "4" }));
    press("Prompt");
    expect(host.querySelector("pre")!.textContent).toBe(cut);
    expect(button("Answer").textContent).toContain("1 character");
    expect(button("Answer").textContent).not.toContain("characters");
  });

  it.each<[AiInfo["role"], string, string]>([
    ["agent", "Prompt", "Answer"],
    ["tool", "Input", "Output"],
    ["retrieval", "Input", "Output"],
    ["embedding", "Input", "Output"],
  ])("calls what goes in and out of %s by its name", (role, input, output) => {
    show(step({ role, input: "in", output: "out" }));
    expect([...host.querySelectorAll("button")].map((b) => b.textContent?.split(/ ?\d/)[0])).toEqual([input, output]);
  });

  it("says so when a finished model call came without its prompt and answer", () => {
    show(asked({ model: "gpt-4o" }));
    expect(text()).toContain("no prompt or answer");
  });

  it("doesn't say so while it runs, or about a tool", () => {
    show(asked({ model: "gpt-4o" }, { state: "running", endMs: null }));
    expect(text()).not.toContain("no prompt or answer");
    act(() => root.render(<AiDetail step={step({ role: "tool", name: "search" })} under={[]} />));
    expect(text()).not.toContain("no prompt or answer");
  });

  it("has nothing to add to any other step", () => {
    show(step());
    expect(text()).toBe("");
  });
});
