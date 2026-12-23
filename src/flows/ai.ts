/**
 * What an AI SDK says about a span: which agent, model or tool it was, how many tokens it
 * took, what went in and what came out.
 *
 * SDKs name these things in three styles: Langfuse's, OpenTelemetry's GenAI names and
 * OpenInference's. A span can carry several, so every lookup lists them in that order of
 * trust. The GenAI names still change between releases; everything Auxin knows about any of
 * the three belongs in this file, checked against what real SDKs sent (fixtures/ai).
 *
 * `input` and `output` are whole prompts and answers. Keep them on screen only: never in a
 * step's text, which run history saves.
 */
import type { Span } from "../lib/api";
import { reader, type Read } from "./spans";

export interface AiInfo {
  role: "agent" | "model" | "tool" | "retrieval" | "embedding";
  /** What the code calls it. Only Langfuse names model calls too. */
  name?: string;
  model?: string;
  provider?: string;
  inputTokens?: number;
  outputTokens?: number;
  /** Only when the SDK reports it. */
  costUsd?: number;
  input?: string;
  output?: string;
  finishReason?: string;
  conversationId?: string;
}

const ROLES = new Map<string, AiInfo["role"]>([
  // langfuse.observation.type
  ["agent", "agent"],
  ["generation", "model"],
  ["embedding", "embedding"],
  ["tool", "tool"],
  ["retriever", "retrieval"],
  // gen_ai.operation.name
  ["invoke_agent", "agent"],
  ["chat", "model"],
  ["generate_content", "model"],
  ["text_completion", "model"],
  ["embeddings", "embedding"],
  ["execute_tool", "tool"],
  ["retrieval", "retrieval"],
  // openinference.span.kind, which also has AGENT, EMBEDDING, TOOL and RETRIEVER
  ["llm", "model"],
  // llm.request.type, which also has chat and embedding
  ["completion", "model"],
]);

/** What the span says about AI, or null for any other span. */
export function aiInfo(s: Span): AiInfo | null {
  const read = reader(s);
  const role = roleOf(read);
  if (!role) return null;
  const usage = numbers(read("langfuse.observation.usage_details"));
  const cost = numbers(read("langfuse.observation.cost_details"));
  const info: AiInfo = {
    role,
    name: nameOf(s, role, read),
    model: read("langfuse.observation.model.name", "gen_ai.request.model", "gen_ai.response.model", "llm.model_name", "embedding.model_name"),
    provider: providerOf(read("gen_ai.provider.name", "gen_ai.system", "llm.provider", "llm.system")),
    inputTokens: tokens(usage, "input", "prompt_tokens") ?? number(read("gen_ai.usage.input_tokens", "gen_ai.usage.prompt_tokens", "llm.token_count.prompt")),
    outputTokens:
      tokens(usage, "output", "completion_tokens") ??
      number(read("gen_ai.usage.output_tokens", "gen_ai.usage.completion_tokens", "llm.token_count.completion")),
    costUsd: sum(cost.filter(([k]) => k === "total")) ?? sum(cost) ?? number(read("llm.cost.total")),
    input: read("langfuse.observation.input", "gen_ai.input.messages", "gen_ai.tool.call.arguments", "gen_ai.retrieval.query.text", "input.value"),
    output: read("langfuse.observation.output", "gen_ai.output.messages", "gen_ai.tool.call.result", "gen_ai.retrieval.documents", "output.value"),
    // A list, sent as [stop] or ["stop"].
    finishReason: read("gen_ai.response.finish_reasons", "llm.finish_reason")?.replace(/[[\]"]/g, "") || undefined,
    conversationId: read("gen_ai.conversation.id", "session.id"),
  };
  return Object.fromEntries(Object.entries(info).filter(([, v]) => v !== undefined)) as unknown as AiInfo;
}

/** "1,240 in · 310 out", without what wasn't reported. */
export function tokenCounts({ inputTokens, outputTokens }: AiInfo): string {
  const count = (n: number | undefined, way: string) => (n === undefined ? [] : [`${n.toLocaleString("en-US")} ${way}`]);
  return [...count(inputTokens, "in"), ...count(outputTokens, "out")].join(" · ");
}

/** Attributes with what was said to an agent, a model or a tool, or what came back. */
const CONTENT = [
  /^langfuse\.(observation|trace)\.(input|output)$/,
  /^gen_ai\.(input\.messages|output\.messages|system_instructions|tool\.definitions|tool\.call\.(arguments|result))$/,
  /^gen_ai\.(retrieval\.(query\.text|documents)|task\.(input|output))$/,
  /^((input|output)\.value|traceloop\.entity\.(input|output))$/,
  // One attribute per message or document, or per part of one. Only the parts named here say nothing.
  /^(gen_ai\.(prompt|completion)|llm\.((input|output)_messages|prompts|completions|choices|tools|prompt_template|function_call)|(retrieval\.|reranker\.(input|output)_)documents|(input|output)\.(images|documents)|embedding\.embeddings)(\.(?!(.*[._])?(role|id|name|type|reason|score|version)$).*)?$/,
  // A request's settings can have the system prompt among them.
  /^(reranker\.query|llm\.invocation_parameters|traceloop\.prompt\.template(_variables(\..*)?)?)$/,
  // The AI SDK's own names, before version 7.
  /^ai\.(prompt(\..*)?|request\.text|response\.(text|object|reasoning|toolCalls)|toolCall\.(args|result)|values?)$/,
];

/** Whether an attribute may hold a prompt or an answer. Those are only shown when asked for. */
export const isContent = (name: string) => CONTENT.some((names) => names.test(name));

/** The AI SDK's span around each round of an agent ("step 1"). It only groups what's inside. */
export const isAgentRound = (read: Read) => read("gen_ai.operation.name") === "agent_step";

function roleOf(read: Read): AiInfo["role"] | undefined {
  const operation = read("gen_ai.operation.name");
  const said = [read("langfuse.observation.type"), operation, read("openinference.span.kind"), read("llm.request.type")];
  const role = said.map((x) => ROLES.get(x?.toLowerCase() ?? "")).find(Boolean);
  // Before there was an operation name, only model calls named a model.
  return role ?? (!operation && read("gen_ai.request.model") ? "model" : undefined);
}

function nameOf(s: Span, role: AiInfo["role"], read: Read): string | undefined {
  if (read("langfuse.observation.type")) return s.name;
  // GenAI also puts the agent's name on the model calls it makes.
  if (role === "model" || role === "embedding") return undefined;
  const given = { agent: ["gen_ai.agent.name", "agent.name"], tool: ["gen_ai.tool.name", "tool.name"], retrieval: ["gen_ai.data_source.id"] }[role];
  // OpenInference names the span after the function it wraps.
  return read(...given) ?? (read("openinference.span.kind") ? s.name : undefined);
}

/** "OpenAI" and the AI SDK's "openai.chat" are the same provider as "openai". */
const providerOf = (name: string | undefined) => name?.toLowerCase().replace(/\.(chat|completion|responses|messages|embedding)$/, "");

/** The numbers in a JSON object. Anything else in it, or text that isn't JSON, is left out. */
function numbers(json: string | undefined): [string, number][] {
  try {
    return Object.entries((JSON.parse(json ?? "null") ?? {}) as object).filter((e): e is [string, number] => typeof e[1] === "number");
  } catch {
    return [];
  }
}

/**
 * Langfuse takes cached and reasoning tokens out of "input" and "output" and reports them
 * beside it ("input_cache_read"). The "priority" ones are the same tokens a second time.
 */
const tokens = (usage: [string, number][], side: "input" | "output", openaiName: string) =>
  sum(usage.filter(([k]) => k === openaiName || (k.startsWith(side) && !k.startsWith(`${side}_priority`))));

const sum = (parts: [string, number][]) => (parts.length ? parts.reduce((total, [, n]) => total + n, 0) : undefined);

/** Undefined for a value the receiver masked, so it never shows as 0. */
const number = (text: string | undefined) => (text && Number.isFinite(Number(text)) ? Number(text) : undefined);
