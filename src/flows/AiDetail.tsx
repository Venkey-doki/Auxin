/**
 * What the journey says about agents, models and tools (docs/flows-spec.md §5.0): the tokens and cost
 * in their rows, and what an opened one has beyond that. Prompts and answers stay hidden until asked for.
 */
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { cx } from "../components/ui";
import { tokenCounts, type AiInfo } from "./ai";
import type { JourneyStep } from "./journey";

/** What an AI step's row says. The tokens of a model call have their own place, at the end of the row. */
export function rowText({ kind, text }: JourneyStep, ai: AiInfo): string {
  if (kind === "agent") return ai.name ? `${ai.name} (agent)` : "agent";
  return text.replace(` (${tokenCounts(ai)})`, "");
}

const count = (n: number) => n.toLocaleString("en-US");

/** SDKs report many decimals. Below a dollar, four of them still tell two calls apart. */
function dollars(usd: number): string {
  if (usd > 0 && usd < 0.0001) return "<$0.0001";
  return `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: usd < 1 ? 4 : 2 })}`;
}

function tokensOf({ inputTokens, outputTokens }: AiInfo): number | undefined {
  return inputTokens === undefined && outputTokens === undefined ? undefined : (inputTokens ?? 0) + (outputTokens ?? 0);
}

/**
 * What the model calls among these steps add up to; undefined when none of them said. Only calls
 * count, because an agent's own numbers are those of its calls again.
 */
function total(steps: JourneyStep[], of: (ai: AiInfo) => number | undefined): { sum: number; more: string } | undefined {
  const calls = steps.flatMap((s) => (s.kind === "model" && s.ai ? [{ n: of(s.ai), ended: s.state === "ok" }] : []));
  const known = calls.flatMap(({ n }) => n ?? []);
  if (!known.length) return undefined;
  // A call that ended without saying makes the sum a lower bound.
  return { sum: known.reduce((a, b) => a + b), more: calls.some((c) => c.ended && c.n === undefined) ? "+" : "" };
}

/** "3,900 tokens" for the model calls among these steps, or "" when none were reported. */
export function tokensIn(steps: JourneyStep[]): string {
  const t = total(steps, tokensOf);
  return t ? `${count(t.sum)}${t.more} ${t.sum === 1 ? "token" : "tokens"}` : "";
}

/** The same with their cost: "3,900 tokens · $0.0104". */
export function usageOf(steps: JourneyStep[]): string {
  const cost = total(steps, (ai) => ai.costUsd);
  return [tokensIn(steps), cost && dollars(cost.sum) + cost.more].filter(Boolean).join(" · ");
}

/** Explains a total to whoever hovers over it. */
export const USAGE_HELP = "Adds up the model calls. A + means that some of them didn't report theirs.";

const HEADING: Record<AiInfo["role"], string> = { agent: "Agent", model: "Model call", tool: "Tool", retrieval: "Document search", embedding: "Embeddings" };

/** An opened agent, model or tool: what its SDK reported. Nothing for any other step. `under` is what an agent did. */
export function AiDetail({ step, under }: { step: JourneyStep; under: JourneyStep[] }) {
  const { ai } = step;
  if (!ai) return null;
  // An SDK may report an agent's sum without its calls.
  const calls = step.kind === "agent" ? usageOf(under) : "";
  const facts = Object.entries({
    // The row already names an agent or a tool.
    Name: step.kind === "model" && ai.name,
    Model: ai.model,
    Provider: ai.provider,
    "Model calls": calls,
    Tokens: !calls && tokenCounts(ai),
    Cost: !calls && ai.costUsd !== undefined && dollars(ai.costUsd),
    "Stopped because": ai.finishReason,
    Conversation: ai.conversationId,
  }).filter(([, value]) => value);
  const isTalk = ai.role === "agent" || ai.role === "model";
  return (
    <div className="border-b border-line px-4 pt-2 pb-2.5 text-sm">
      <div className="text-xs font-semibold tracking-wider text-fg-3 uppercase">{HEADING[ai.role]}</div>
      {facts.length > 0 && (
        <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-0.5 leading-[18px]">
          {facts.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-fg-3">{name}</dt>
              <dd className="font-mono break-words text-fg select-text">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="mt-1 grid gap-1">
        {ai.input && <Folded label={isTalk ? "Prompt" : "Input"} text={ai.input} />}
        {ai.output && <Folded label={isTalk ? "Answer" : "Output"} text={ai.output} />}
      </div>
      {ai.role === "model" && step.state === "ok" && !ai.input && !ai.output && (
        <p className="mt-1 text-fg-3">This trace has no prompt or answer. Some SDKs only send them when told to.</p>
      )}
    </div>
  );
}

/** A text that is hidden until it's opened. Shown as it came: it may be cut or partly masked, so it can't be parsed. */
export function Folded({ label, text }: { label: string; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-w-0">
      <button className="flex items-center gap-1 rounded text-fg-2 hover:text-fg" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ChevronRight className={cx("size-3 flex-none transition-transform", open && "rotate-90")} aria-hidden />
        {label}{" "}
        <span className="text-xs text-fg-3">
          {count(text.length)} {text.length === 1 ? "character" : "characters"}
        </span>
      </button>
      {open && (
        // In reach of the Tab key, so the keyboard can scroll it.
        <pre
          tabIndex={0}
          aria-label={label}
          className="mt-1 max-h-72 overflow-y-auto rounded-md border border-line bg-bg px-3 py-2 font-mono text-xs leading-[18px] break-words whitespace-pre-wrap text-fg select-text"
        >
          {text}
        </pre>
      )}
    </div>
  );
}
