/**
 * What an AI SDK says about a span: which agent, model or tool it was, how many tokens it
 * took, what went in and what came out.
 *
 * SDKs name these things in four styles: Langfuse's, OpenTelemetry's GenAI names,
 * OpenInference's, and those the AI SDK (npm "ai") had before version 7. A span can carry
 * several, so every lookup lists them in that order of trust. Pydantic AI adds a few of its own
 * to GenAI's. The GenAI names still change between releases; everything Auxin knows about any of
 * them belongs in this file, checked against what real SDKs sent (fixtures/ai).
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

/**
 * ai.operationId, before version 7 of the AI SDK. Its model calls aren't here, because they name their model as GenAI
 * does. Version 7 calls the first four an agent too, also without tools or a name.
 */
const AI_SDK_ROLES: [RegExp, AiInfo["role"]][] = [
  [/^ai\.(generate|stream)(Text|Object)$/, "agent"],
  [/^ai\.embed(Many)?(\.doEmbed)?$/, "embedding"],
  [/^ai\.toolCall$/, "tool"],
];

/** What the span says about AI, or null for any other span. */
export function aiInfo(s: Span): AiInfo | null {
  const read = reader(s);
  const role = roleOf(read);
  if (!role) return null;
  const told = inEvents(s);
  const usage = numbers(read("langfuse.observation.usage_details"));
  const cost = numbers(read("langfuse.observation.cost_details"));
  const info: AiInfo = {
    role,
    name: nameOf(s, role, read),
    model: read("langfuse.observation.model.name", "gen_ai.request.model", "gen_ai.response.model", "llm.model_name", "embedding.model_name", "ai.model.id"),
    provider: providerOf(read("gen_ai.provider.name", "gen_ai.system", "llm.provider", "llm.system", "ai.model.provider")),
    // Versions 4 and 5 of the AI SDK also have "ai.usage.promptTokens", which for an agent can be its last answer's only.
    inputTokens:
      tokens(usage, "input", "prompt_tokens") ??
      number(read("gen_ai.usage.input_tokens", "gen_ai.usage.prompt_tokens", "llm.token_count.prompt", "ai.usage.inputTokens", "ai.usage.tokens")),
    outputTokens:
      tokens(usage, "output", "completion_tokens") ??
      number(read("gen_ai.usage.output_tokens", "gen_ai.usage.completion_tokens", "llm.token_count.completion", "ai.usage.outputTokens")),
    costUsd: sum(cost.filter(([k]) => k === "total")) ?? sum(cost) ?? number(read("llm.cost.total", "operation.cost")),
    input:
      read(
        "langfuse.observation.input",
        "gen_ai.input.messages",
        "gen_ai.tool.call.arguments",
        "gen_ai.retrieval.query.text",
        "pydantic_ai.all_messages",
        "tool_arguments",
        "input.value",
        "ai.prompt.messages",
        "ai.prompt",
        "ai.toolCall.args",
        "ai.value",
        "ai.values",
      ) ?? told.input,
    output:
      read(
        "langfuse.observation.output",
        "gen_ai.output.messages",
        "gen_ai.tool.call.result",
        "gen_ai.retrieval.documents",
        "final_result",
        "tool_response",
        "output.value",
        "ai.toolCall.result",
        "ai.embedding",
        "ai.embeddings",
      ) ??
      // What the model wrote, and which tools it asked for.
      (["ai.response.text", "ai.response.toolCalls", "ai.response.object"].flatMap((name) => read(name) ?? []).join("\n") || told.output),
    // A list, sent as [stop] or ["stop"].
    finishReason: read("gen_ai.response.finish_reasons", "llm.finish_reason", "ai.response.finishReason")?.replace(/[[\]"]/g, "") || undefined,
    conversationId: read("gen_ai.conversation.id", "session.id"),
  };
  return Object.fromEntries(Object.entries(info).filter(([, v]) => v !== undefined)) as unknown as AiInfo;
}

/**
 * What went in and came out as GenAI's events tell it: one with everything ("gen_ai.content.prompt"),
 * one for each message ("gen_ai.user.message", "gen_ai.choice"), or several with some of it each.
 */
function inEvents({ events = [] }: Span): Pick<AiInfo, "input" | "output"> {
  const texts = events
    .filter((e) => e.name.startsWith("gen_ai."))
    .flatMap((e) =>
      e.attributes.filter(([name]) => !isPlain(name)).map(([name, text]) => ({ text, isOutput: /choice|completion|output/.test(`${e.name} ${name}`) })),
    );
  const all = (isOutput: boolean) =>
    texts
      .filter((t) => t.isOutput === isOutput)
      .map((t) => t.text)
      .join("\n") || undefined;
  return { input: all(false), output: all(true) };
}

/** "1,240 in · 310 out", without what wasn't reported. */
export function tokenCounts({ inputTokens, outputTokens }: AiInfo): string {
  const count = (n: number | undefined, way: string) => (n === undefined ? [] : [`${n.toLocaleString("en-US")} ${way}`]);
  return [...count(inputTokens, "in"), ...count(outputTokens, "out")].join(" · ");
}

/** An attribute of this kind says that an AI library made the span, or added to it. */
const AI_LIBRARY =
  /^(gen_ai|llm|ai|langfuse|openinference|traceloop|pydantic_ai|crewai|mastra|mcp|gcp\.vertex\.agent|(in|out)put|retrieval|reranker|embedding)\./;

/**
 * What a name ends in when it only says how something was done: "llm.input_messages.0.message.role",
 * "ai.settings.maxRetries". Not here: "system" and "user", which are also who said something.
 */
const PLAIN_WORDS = new Set(
  (
    "id name role type kind model provider version release environment operation status level reason reasons score index path " +
    "count tokens temperature seed penalty dimensions retries duration ms timestamp stream streaming"
  ).split(" "),
);
const PLAIN_NAMES = [
  // What every library says about its requests, queries and errors.
  /^(http|url|server|client|net|network|rpc|messaging|error|exception)\./,
  /^db\.(system|name|user|namespace|collection|operation|statement|query\.(text|summary))(\.|$)/,
  /^(gen_ai|llm)\.system$|\.headers\./,
  /(^|[._])(usage|token_count|cost)([._]|$)/,
  // Too short to go by the last word: "top_p", "topK", "n".
  /(^|[._])(top_?[pkn]|n)$/i,
];
/** The application names what comes after these, and it goes into a prompt or a tool. */
const FILLED_IN = /(variables|arguments|args|context)\./;

function isPlain(name: string): boolean {
  if (FILLED_IN.test(name)) return false;
  // Capitals in a row are one word, as in "promptJSON".
  const lastWord = name
    .replace(/([^A-Z])([A-Z])/g, "$1.$2")
    .split(/[._]/)
    .pop()!;
  return PLAIN_WORDS.has(lastWord.toLowerCase()) || PLAIN_NAMES.some((names) => names.test(name));
}

/**
 * The names of a span's attributes, and of those of its events, that may hold a prompt, an answer, or
 * what went in and out of a tool. Those are only shown when asked for. Every AI library has names of
 * its own for them, and new ones with each version, so in its spans everything counts that isn't known
 * to be plain.
 */
export function contentOf({ attributes, events = [] }: Span): Set<string> {
  const names = [...attributes, ...events.flatMap((e) => e.attributes)].map(([name]) => name);
  const isAi = [...names, ...events.map((e) => e.name)].some((name) => AI_LIBRARY.test(name));
  return new Set(isAi ? names.filter((name) => !isPlain(name)) : []);
}

/** The AI SDK's span around each round of an agent ("step 1"). It only groups what's inside. */
export const isAgentRound = (read: Read) => read("gen_ai.operation.name") === "agent_step";

/**
 * A tool that the AI SDK ran, before version 7. While an answer streams in, it does so inside the model call
 * that asked for the tool.
 */
export const isAiSdkTool = (read: Read) => !!read("ai.toolCall.name");

function roleOf(read: Read): AiInfo["role"] | undefined {
  const operation = read("gen_ai.operation.name");
  const said = [read("langfuse.observation.type"), operation, read("openinference.span.kind"), read("llm.request.type")];
  const role =
    said.map((x) => ROLES.get(x?.toLowerCase() ?? "")).find(Boolean) ?? AI_SDK_ROLES.find(([names]) => names.test(read("ai.operationId") ?? ""))?.[1];
  // Before there was an operation name, only model calls named a model.
  return role ?? (!operation && read("gen_ai.request.model") ? "model" : undefined);
}

function nameOf(s: Span, role: AiInfo["role"], read: Read): string | undefined {
  if (read("langfuse.observation.type")) return s.name;
  // GenAI also puts the agent's name on the model calls it makes.
  if (role === "model" || role === "embedding") return undefined;
  const given = {
    agent: ["gen_ai.agent.name", "agent.name", "ai.telemetry.functionId"],
    tool: ["gen_ai.tool.name", "tool.name", "ai.toolCall.name"],
    retrieval: ["gen_ai.data_source.id"],
  }[role];
  // OpenInference names the span after the function it wraps.
  return read(...given) ?? (read("openinference.span.kind") ? s.name : undefined);
}

/** "OpenAI" and the AI SDK's "openai.chat" are the same provider as "openai". */
const providerOf = (name: string | undefined) => name?.toLowerCase().replace(/\.(chat|completion|responses|messages|(text)?embedding)$/, "");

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
