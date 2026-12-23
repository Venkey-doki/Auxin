/**
 * The fixtures are what real SDKs sent while talking to a local stand-in for a model
 * server, passed through the receiver's own `flatten()`:
 * - ai-sdk-7: ai 7.1.18 with @ai-sdk/otel 1.0.209 (OpenTelemetry GenAI names)
 * - ai-sdk-6: ai 6.0.352 (GenAI names, without an operation name)
 * - openllmetry-0.38: opentelemetry-instrumentation-openai 0.38.9 (the names GenAI had before)
 * - langfuse-5: langfuse 5.3.0 for Python, with its OpenAI wrapper
 * - openinference-0.1: openinference-instrumentation 0.1.86 and -openai 0.1.81
 * To cover a newer SDK, capture it the same way; don't edit these by hand.
 */
import { describe, expect, it } from "vitest";
import type { Span } from "../lib/api";
import { aiInfo, isContent } from "./ai";
import aiSdk6 from "./fixtures/ai/ai-sdk-6.json";
import aiSdk7 from "./fixtures/ai/ai-sdk-7.json";
import langfuse from "./fixtures/ai/langfuse-5.json";
import openinference from "./fixtures/ai/openinference-0.1.json";
import openllmetry from "./fixtures/ai/openllmetry-0.38.json";

const spansOf = (fixture: unknown) => [...(fixture as Span[])].sort((a, b) => a.startMs - b.startMs);
const infos = (fixture: unknown) => spansOf(fixture).map((s) => [s.name, aiInfo(s)]);

const span = (attributes: Record<string, string>, name = "span"): Span => ({
  traceId: "t",
  spanId: "s",
  parentSpanId: null,
  name,
  kind: "client",
  service: "api",
  startMs: 0,
  durationMs: 1,
  status: "unset",
  statusMessage: null,
  attributes: Object.entries(attributes),
  links: [],
});

const QUESTION = "Where is order 42?";
const ANSWER = "Order 42 left the warehouse this morning.";
/** The second request to the model repeats the whole conversation. */
const wholeConversation = expect.stringMatching(/Where is order 42\?.*search_orders.*shipped/) as string;

describe("what real SDKs send", () => {
  it("OpenTelemetry GenAI names (AI SDK 7)", () => {
    const asked = '[{"role":"user","parts":[{"type":"text","content":"Where is order 42?"}]}]';
    const call = '{"type":"tool_call","id":"toolu_1","name":"search_orders","arguments":{"query":"order 42"}}';
    const model = { role: "model", model: "claude-sonnet-4-5", provider: "anthropic" };
    expect(infos(aiSdk7)).toEqual([
      [
        "invoke_agent claude-sonnet-4-5",
        {
          ...model,
          role: "agent",
          name: "planner",
          inputTokens: 2820,
          outputTokens: 334,
          input: asked,
          output: expect.stringContaining(ANSWER) as string,
          finishReason: "stop",
        },
      ],
      [
        "chat claude-sonnet-4-5",
        {
          ...model,
          inputTokens: 1240,
          outputTokens: 310,
          input: asked,
          output: `[{"role":"assistant","parts":[${call}],"finish_reason":"tool_call"}]`,
          finishReason: "tool-calls",
        },
      ],
      ["step 1", null],
      ["execute_tool search_orders", { role: "tool", name: "search_orders", input: '{"query":"order 42"}', output: '{"id":42,"state":"shipped"}' }],
      [
        "chat claude-sonnet-4-5",
        {
          ...model,
          inputTokens: 1580,
          outputTokens: 24,
          input: wholeConversation,
          output: `[{"role":"assistant","parts":[{"type":"text","content":"${ANSWER}"}],"finish_reason":"stop"}]`,
          finishReason: "stop",
        },
      ],
      ["step 2", null],
      ["embeddings text-embedding-3-small", { role: "embedding", model: "text-embedding-3-small", provider: "openai", inputTokens: 8 }],
      ["embeddings text-embedding-3-small", { role: "embedding", model: "text-embedding-3-small", provider: "openai" }],
    ]);
  });

  it("GenAI names without an operation name (AI SDK 6)", () => {
    expect(infos(aiSdk6)).toEqual([
      ["ai.generateText", null],
      [
        "ai.generateText.doGenerate",
        { role: "model", model: "claude-sonnet-4-5", provider: "anthropic", inputTokens: 1580, outputTokens: 24, finishReason: "stop" },
      ],
    ]);
  });

  it("the names GenAI had before (OpenLLMetry 0.38)", () => {
    expect(infos(openllmetry)).toEqual([
      ["openai.embeddings", { role: "embedding", model: "text-embedding-3-small", provider: "openai", inputTokens: 8 }],
      ["openai.chat", { role: "model", model: "gpt-4o", provider: "openai", inputTokens: 1580, outputTokens: 24 }],
    ]);
  });

  it("Langfuse", () => {
    const chat = { conversationId: "chat-7" };
    const args = '{"args": ["Where is order 42?"], "kwargs": {}}';
    expect(infos(langfuse)).toEqual([
      ["planner", { ...chat, role: "agent", name: "planner", input: args, output: ANSWER }],
      [
        "OpenAI-embedding",
        {
          ...chat,
          role: "embedding",
          name: "OpenAI-embedding",
          model: "text-embedding-3-small",
          inputTokens: 8,
          input: QUESTION,
          output: '{"dimensions": 3, "count": 1}',
        },
      ],
      ["find_policies", { ...chat, role: "retrieval", name: "find_policies", input: args, output: '["Orders ship within two days."]' }],
      [
        "plan",
        {
          ...chat,
          role: "model",
          name: "plan",
          model: "gpt-4o-2024-08-06",
          inputTokens: 1240,
          outputTokens: 310,
          costUsd: 0.0062,
          input: expect.stringContaining(QUESTION) as string,
          output: expect.stringContaining("search_orders") as string,
        },
      ],
      [
        "search_orders",
        { ...chat, role: "tool", name: "search_orders", input: '{"args": ["order 42"], "kwargs": {}}', output: '{"id": 42, "state": "shipped"}' },
      ],
      [
        "answer",
        {
          ...chat,
          role: "model",
          name: "answer",
          model: "gpt-4o-2024-08-06",
          inputTokens: 1580,
          outputTokens: 24,
          costUsd: 0.00419,
          input: wholeConversation,
          output: `{"role": "assistant", "content": "${ANSWER}"}`,
        },
      ],
    ]);
  });

  it("OpenInference", () => {
    const chat = { conversationId: "chat-7" };
    const model = { ...chat, role: "model", model: "gpt-4o-2024-08-06", provider: "openai" };
    expect(infos(openinference)).toEqual([
      ["planner", { ...chat, role: "agent", name: "planner", input: QUESTION, output: ANSWER }],
      [
        "CreateEmbeddings",
        {
          ...chat,
          role: "embedding",
          model: "text-embedding-3-small",
          provider: "openai",
          inputTokens: 8,
          input: expect.stringContaining(QUESTION) as string,
          output: expect.stringContaining("[0.1,0.2,0.3]") as string,
        },
      ],
      ["find_policies", { ...chat, role: "retrieval", name: "find_policies", input: QUESTION, output: '["Orders ship within two days."]' }],
      [
        "ChatCompletion",
        {
          ...model,
          inputTokens: 1240,
          outputTokens: 310,
          input: expect.stringContaining(QUESTION) as string,
          output: expect.stringContaining("search_orders") as string,
          finishReason: "tool_calls",
        },
      ],
      ["search_orders", { ...chat, role: "tool", name: "search_orders", input: '{"query": "order 42"}', output: '{"id": 42, "state": "shipped"}' }],
      [
        "ChatCompletion",
        {
          ...model,
          inputTokens: 1580,
          outputTokens: 24,
          input: wholeConversation,
          output: expect.stringContaining(ANSWER) as string,
          finishReason: "stop",
        },
      ],
    ]);
  });
});

describe("isContent", () => {
  // What was said in the captured runs. The names of agents and tools aren't content.
  const said = /Where is order|left the warehouse|shipped|ship within|"?query"?: ?"order|You help customers/;

  it.each([
    ["ai-sdk-6", aiSdk6],
    ["ai-sdk-7", aiSdk7],
    ["langfuse-5", langfuse],
    ["openinference-0.1", openinference],
    ["openllmetry-0.38", openllmetry],
  ])("finds every attribute with something said in it: %s", (_, fixture) => {
    const attributes = spansOf(fixture).flatMap((s) => s.attributes);
    const names = (list: [string, string][]) => [...new Set(list.map(([k]) => k))].sort();
    const missed = attributes.filter(([k, v]) => said.test(v) && !isContent(k));
    expect(names(missed)).toEqual([]);
    expect(attributes.some(([k]) => isContent(k))).toBe(true);
  });

  // Names from the libraries' conventions. The captured runs don't have them, so no real payload backs these.
  it.each([
    "gen_ai.completion.0.tool_calls.0.arguments",
    "gen_ai.retrieval.documents",
    "langfuse.trace.output",
    "llm.prompts",
    "llm.prompts.0.prompt.text",
    "llm.choices.0.completion.text",
    "llm.function_call",
    "llm.invocation_parameters",
    "llm.prompt_template.template",
    "llm.prompt_template.variables",
    "llm.input_messages.0.message.function_call_arguments_json",
    "llm.input_messages.0.message.contents.1.message_content.text",
    "llm.input_messages.0.message.contents.1.message_content.image.image.url",
    "reranker.query",
    "reranker.input_documents.0.document.content",
    "reranker.output_documents.0.document.content",
    "reranker.output_documents.0.document.metadata",
    "retrieval.documents.0.document.content",
    "traceloop.entity.input",
    "traceloop.prompt.template",
    "traceloop.prompt.template_variables.question",
    "ai.toolCall.args",
    "ai.request.text",
    "gen_ai.task.input",
    "gen_ai.task.output",
    "input.images.0.image.url",
    "output.images.0.image.url",
    "input.documents.0.document.url",
    "output.documents.0.document.content",
  ])("%s is hidden too", (name) => {
    expect(isContent(name)).toBe(true);
  });

  it.each([
    "gen_ai.request.model",
    "gen_ai.usage.completion_tokens",
    "gen_ai.usage.input_tokens",
    "gen_ai.tool.name",
    "gen_ai.completion.0.finish_reason",
    "gen_ai.prompt.0.role",
    "llm.input_messages.0.message.role",
    "llm.input_messages.0.message.tool_call_id",
    "llm.input_messages.0.message.function_call_name",
    "llm.output_messages.0.message.tool_calls.0.tool_call.function.name",
    "llm.output_messages.0.message.tool_calls.0.tool_call.id",
    "llm.prompt_template.version",
    "reranker.model_name",
    "reranker.top_k",
    "reranker.output_documents.0.document.id",
    "reranker.output_documents.0.document.score",
    "llm.model_name",
    "langfuse.observation.type",
    "langfuse.observation.usage_details",
    "input.mime_type",
    "input.documents.0.document.id",
    "ai.request.headers.user-agent",
    "tool.name",
    "http.route",
    "db.query.text",
  ])("%s stays in sight", (name) => {
    expect(isContent(name)).toBe(false);
  });
});

describe("aiInfo", () => {
  it.each<[string, Record<string, string>]>([
    ["an HTTP call", { "http.request.method": "POST", "url.full": "https://api.openai.com/v1/chat/completions", "server.address": "api.openai.com" }],
    ["a database query", { "db.system.name": "postgresql", "db.query.text": "SELECT * FROM tools" }],
    ["a sent message", { "messaging.system": "kafka", "messaging.destination.name": "agent" }],
    ["no attributes", {}],
    ["a chain, which is only a group of steps", { "openinference.span.kind": "CHAIN", "input.value": "hi" }],
    ["a plain Langfuse span", { "langfuse.observation.type": "span", "langfuse.observation.input": "hi" }],
    ["setting an agent up", { "gen_ai.operation.name": "create_agent", "gen_ai.agent.name": "planner", "gen_ai.request.model": "gpt-4o" }],
    ["a word every object knows", { "gen_ai.operation.name": "constructor" }],
  ])("%s is not AI", (_, attributes) => {
    expect(aiInfo(span(attributes))).toBeNull();
  });

  it("trusts Langfuse first, then GenAI, then OpenInference", () => {
    const openinferenceNames = {
      "openinference.span.kind": "LLM",
      "llm.model_name": "third",
      "llm.system": "third",
      "llm.token_count.prompt": "3",
      "llm.cost.total": "3",
      "input.value": "third",
      "output.value": "third",
    };
    const genaiNames = {
      "gen_ai.operation.name": "embeddings",
      "gen_ai.request.model": "second",
      "gen_ai.provider.name": "second",
      "gen_ai.usage.input_tokens": "2",
      "gen_ai.input.messages": "second",
      "gen_ai.output.messages": "second",
    };
    const langfuseNames = {
      "langfuse.observation.type": "generation",
      "langfuse.observation.model.name": "first",
      "langfuse.observation.usage_details": '{"input":1}',
      "langfuse.observation.cost_details": '{"total":1}',
      "langfuse.observation.input": "first",
      "langfuse.observation.output": "first",
    };
    expect(aiInfo(span({ ...openinferenceNames, ...genaiNames, ...langfuseNames }, "answer"))).toEqual({
      role: "model",
      name: "answer",
      model: "first",
      provider: "second",
      inputTokens: 1,
      costUsd: 1,
      input: "first",
      output: "first",
    });
    expect(aiInfo(span({ ...openinferenceNames, ...genaiNames }))).toEqual({
      role: "embedding",
      model: "second",
      provider: "second",
      inputTokens: 2,
      costUsd: 3,
      input: "second",
      output: "second",
    });
    expect(aiInfo(span(openinferenceNames))).toMatchObject({ role: "model", model: "third", provider: "third", inputTokens: 3, costUsd: 3 });
  });

  it("falls through a Langfuse type that says nothing about AI", () => {
    expect(aiInfo(span({ "langfuse.observation.type": "span", "openinference.span.kind": "TOOL", "tool.name": "search" }))).toMatchObject({ role: "tool" });
  });

  it("reads a retrieval by GenAI names", () => {
    const attributes = {
      "gen_ai.operation.name": "retrieval",
      "gen_ai.data_source.id": "policies",
      "gen_ai.retrieval.query.text": "shipping",
      "gen_ai.retrieval.documents": "[]",
    };
    expect(aiInfo(span(attributes))).toEqual({ role: "retrieval", name: "policies", input: "shipping", output: "[]" });
  });

  it("a model call inside an agent isn't named after the agent", () => {
    expect(aiInfo(span({ "gen_ai.operation.name": "chat", "gen_ai.agent.name": "planner" }))).toEqual({ role: "model" });
  });

  it("adds the tokens Langfuse counts apart, and leaves out the ones it counts twice", () => {
    const usage = (details: object) => {
      const info = aiInfo(span({ "langfuse.observation.type": "generation", "langfuse.observation.usage_details": JSON.stringify(details) }));
      return [info?.inputTokens, info?.outputTokens];
    };
    // Langfuse takes cached and reasoning tokens out of "input" and "output".
    expect(usage({ input: 100, input_cache_read: 900, output: 20, output_reasoning: 30, total: 1050 })).toEqual([1000, 50]);
    expect(usage({ input: 100, input_priority: 100, output: 20, output_priority: 20 })).toEqual([100, 20]);
    expect(usage({ input_tokens: 100, input_tokens_details: { cached_tokens: 90 }, output_tokens: 0 })).toEqual([100, 0]);
    expect(usage({ total: 5 })).toEqual([undefined, undefined]);
  });

  it("adds up the parts of a cost that has no total", () => {
    const cost = (details: string) => aiInfo(span({ "langfuse.observation.type": "generation", "langfuse.observation.cost_details": details }))?.costUsd;
    expect(cost('{"input":0.25,"output":0.5}')).toBe(0.75);
    expect(cost('{"input":0.25,"output":0.5,"total":0.7}')).toBe(0.7);
    expect(cost("{}")).toBeUndefined();
  });

  it("leaves out numbers it can't read, instead of showing 0", () => {
    for (const odd of ["••••••", "", "[1", "null", '"x"', '{"input":"1"}']) {
      const names = ["langfuse.observation.usage_details", "langfuse.observation.cost_details", "gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens"];
      const attributes = Object.fromEntries(names.map((n) => [n, odd]));
      expect(aiInfo(span({ "gen_ai.operation.name": "chat", ...attributes }))).toEqual({ role: "model" });
    }
  });

  it("reads finish reasons as one text, however they were sent", () => {
    const reason = (sent: string) => aiInfo(span({ "gen_ai.operation.name": "chat", "gen_ai.response.finish_reasons": sent }))?.finishReason;
    expect(["[stop]", '["stop"]', "stop", "[stop, length]", "[]"].map(reason)).toEqual(["stop", "stop", "stop", "stop, length", undefined]);
  });

  it("one provider has one name", () => {
    const provider = (sent: string) => aiInfo(span({ "gen_ai.operation.name": "chat", "gen_ai.system": sent }))?.provider;
    expect(["OpenAI", "openai.chat", "openai.responses", "openai.embedding"].map(provider)).toEqual(["openai", "openai", "openai", "openai"]);
    expect(["aws.bedrock", "azure.ai.openai", "google.vertex.chat"].map(provider)).toEqual(["aws.bedrock", "azure.ai.openai", "google.vertex"]);
  });
});
