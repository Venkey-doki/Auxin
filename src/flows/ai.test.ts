/**
 * The fixtures are what real SDKs sent while talking to a local stand-in for a model
 * server or to their own mock model, passed through the receiver's own `flatten()`:
 * - ai-sdk-7: ai 7.1.18 with @ai-sdk/otel 1.0.209 (OpenTelemetry GenAI names)
 * - ai-sdk-4, ai-sdk-5 and ai-sdk-6: ai 4.3.19, 5.0.303 and 6.0.353 (names of its own, and GenAI's on model calls
 *   only), doing the same as in ai-sdk-7. "ai-sdk-6-stream" is streamText with a tool that throws, then generateObject,
 *   neither with a functionId. ai 3.4.33 has the same names
 * - openllmetry-0.38: opentelemetry-instrumentation-openai 0.38.9 (the names GenAI had before)
 * - langfuse-5: langfuse 5.3.0 for Python, with its OpenAI wrapper
 * - openinference-0.1: openinference-instrumentation 0.1.86 and -openai 0.1.81
 * - pydantic-ai-2: pydantic-ai-slim 2.84.0 (GenAI names and some of its own), with its FunctionModel as the model
 * - strands-1: strands-agents 1.71.0 with a model of its own, which puts what was said in events of the span. The one
 *   called "latest" was run with OTEL_SEMCONV_STABILITY_OPT_IN=gen_ai_latest_experimental
 * To cover a newer SDK, capture it the same way; don't edit these by hand.
 */
import { describe, expect, it } from "vitest";
import type { Span } from "../lib/api";
import { aiInfo, contentOf } from "./ai";
import aiSdk4 from "./fixtures/ai/ai-sdk-4.json";
import aiSdk5 from "./fixtures/ai/ai-sdk-5.json";
import aiSdk6 from "./fixtures/ai/ai-sdk-6.json";
import aiSdk6Stream from "./fixtures/ai/ai-sdk-6-stream.json";
import aiSdk7 from "./fixtures/ai/ai-sdk-7.json";
import langfuse from "./fixtures/ai/langfuse-5.json";
import openinference from "./fixtures/ai/openinference-0.1.json";
import openllmetry from "./fixtures/ai/openllmetry-0.38.json";
import pydanticAi from "./fixtures/ai/pydantic-ai-2.json";
import strands from "./fixtures/ai/strands-1.json";
import strandsLatest from "./fixtures/ai/strands-1-latest.json";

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

  describe("the names the AI SDK had before version 7", () => {
    /** By name, because an outer span and the first one in it can begin in the same millisecond. */
    const byName = (fixture: unknown) => infos(fixture).sort(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0));
    const model = { role: "model", model: "claude-sonnet-4-5", provider: "anthropic" };
    const embedding = { role: "embedding", model: "text-embedding-3-small", provider: "openai", inputTokens: 8 };

    it.each([
      // These two give an agent the counts of its last answer only, which aren't what it took.
      ["4", aiSdk4, {}],
      ["5", aiSdk5, {}],
      ["6", aiSdk6, { inputTokens: 2820, outputTokens: 334 }],
    ])("version %s", (_, fixture, taken) => {
      expect(byName(fixture)).toEqual([
        ["ai.embed", { ...embedding, input: `"${QUESTION}"`, output: "[0.1,0.2,0.3]" }],
        ["ai.embed.doEmbed", { ...embedding, input: `["${QUESTION}"]`, output: "[[0.1,0.2,0.3]]" }],
        [
          "ai.generateText",
          {
            ...model,
            role: "agent",
            name: "planner",
            ...taken,
            input: `{"system":"You help customers find their orders.","prompt":"${QUESTION}"}`,
            output: ANSWER,
            finishReason: "stop",
          },
        ],
        [
          "ai.generateText.doGenerate",
          {
            ...model,
            inputTokens: 1240,
            outputTokens: 310,
            input: expect.stringMatching(/You help customers.*Where is order 42\?"}]}]$/) as string,
            output: expect.stringMatching(/"toolName":"search_orders".*order 42/) as string,
            finishReason: "tool-calls",
          },
        ],
        ["ai.generateText.doGenerate", { ...model, inputTokens: 1580, outputTokens: 24, input: wholeConversation, output: ANSWER, finishReason: "stop" }],
        ["ai.toolCall", { role: "tool", name: "search_orders", input: '{"query":"order 42"}', output: '{"id":42,"state":"shipped"}' }],
      ]);
    });

    it("streams, objects, and a tool that threw", () => {
      const agent = { ...model, role: "agent", input: `{"prompt":"${QUESTION}"}`, finishReason: "stop" };
      const object = '{"state":"shipped"}';
      const input = expect.stringContaining(QUESTION) as string;
      expect(byName(aiSdk6Stream)).toEqual([
        ["ai.generateObject", { ...agent, output: object }],
        ["ai.generateObject.doGenerate", { ...model, inputTokens: 100, outputTokens: 7, input, output: object, finishReason: "stop" }],
        ["ai.streamText", { ...agent, inputTokens: 2820, outputTokens: 334, output: ANSWER }],
        [
          "ai.streamText.doStream",
          {
            ...model,
            inputTokens: 1240,
            outputTokens: 310,
            input,
            // What it wrote, and what it asked for.
            output: expect.stringMatching(/^Let me look\.\n\[{.*"toolName":"search_orders"/) as string,
            finishReason: "tool-calls",
          },
        ],
        ["ai.streamText.doStream", { ...model, inputTokens: 1580, outputTokens: 24, input, output: ANSWER, finishReason: "stop" }],
        ["ai.toolCall", { role: "tool", name: "search_orders", input: '{"query":"order 42"}' }],
      ]);
    });

    it("one provider has one name, also where its embeddings have another ending", () => {
      const provider = (id: string) => aiInfo(span({ "ai.operationId": "ai.embed", "ai.model.provider": id }))?.provider;
      expect(["openai.embedding", "cohere.textEmbedding", "voyage.embedding"].map(provider)).toEqual(["openai", "cohere", "voyage"]);
    });

    it("leaves its other work alone", () => {
      expect(aiInfo(span({ "ai.operationId": "ai.rerank", "ai.model.id": "rerank-v3.5" }))).toBeNull();
    });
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

  it("Pydantic AI, which has names of its own for an agent's conversation and answer", () => {
    const chat = { conversationId: expect.any(String) as string };
    const model = { ...chat, role: "model", model: "gpt-4o", provider: "function", output: expect.stringContaining('"role":"assistant"') as string };
    const agent = aiInfo(spansOf(pydanticAi)[0]);
    expect(infos(pydanticAi)).toEqual([
      ["invoke_agent planner", { ...chat, role: "agent", name: "planner", input: wholeConversation, output: ANSWER }],
      [
        "chat gpt-4o",
        {
          ...model,
          inputTokens: 1240,
          outputTokens: 310,
          costUsd: 0.0062,
          input: '[{"role":"user","parts":[{"type":"text","content":"Where is order 42?"}]}]',
        },
      ],
      ["execute_tool search_orders", { ...chat, role: "tool", name: "search_orders", input: '{"query":"order 42"}', output: '{"id":42,"state":"shipped"}' }],
      ["chat gpt-4o", { ...model, inputTokens: 1580, outputTokens: 24, costUsd: 0.00419, input: wholeConversation }],
    ]);
    // The conversation it keeps ends with the answer.
    expect(agent?.input).toContain(ANSWER);
  });

  it.each([
    ["an event for each message", strands],
    ["events with several", strandsLatest],
  ])("GenAI names with the texts in events, %s (Strands Agents)", (_, fixture) => {
    const [agent, first, tool, second] = spansOf(fixture).flatMap((s) => aiInfo(s) ?? []);
    expect([agent, first, tool, second].map((i) => i.role)).toEqual(["agent", "model", "tool", "model"]);
    expect(agent.input).toContain(QUESTION);
    expect(agent.output).toContain(ANSWER);
    expect(first.input).toMatch(/You help customers\.[^]*Where is order 42\?/);
    expect(first.input).not.toContain("search_orders");
    expect(first.output).toMatch(/search_orders.*"query": ?"order 42"/);
    // Not what else its events say, such as why it stopped.
    expect(first.output).not.toMatch(/^tool_use$/m);
    expect(tool.input).toContain('{"query": "order 42"}');
    expect(tool.output).toContain("Order 42: shipped");
    expect(second.input).toMatch(/Where is order 42\?[^]*search_orders[^]*shipped/);
    expect(second.input).not.toContain(ANSWER);
    expect(second.output).toContain(ANSWER);
  });

  it("the names GenAI had first for such events", () => {
    const events: Span["events"] = [
      { name: "gen_ai.content.prompt", timeMs: 0, attributes: [["gen_ai.prompt", QUESTION]] },
      { name: "retrying", timeMs: 1, attributes: [["note", "once"]] },
      { name: "gen_ai.content.completion", timeMs: 1, attributes: [["gen_ai.completion", ANSWER]] },
    ];
    const chat = { "gen_ai.operation.name": "chat" };
    expect(aiInfo({ ...span(chat), events })).toEqual({ role: "model", input: QUESTION, output: ANSWER });
    // An SDK that has them in both places says the same twice.
    expect(aiInfo({ ...span({ ...chat, "gen_ai.input.messages": "[]", "gen_ai.output.messages": "[1]" }), events })).toMatchObject({
      input: "[]",
      output: "[1]",
    });
  });
});

describe("contentOf", () => {
  // What was said in the captured runs. The names of agents and tools aren't content.
  const said = /Where is order|left the warehouse|shipped|ship within|"?query"?: ?"order|You help customers|Let me look/;

  it.each([
    ["ai-sdk-4", aiSdk4],
    ["ai-sdk-5", aiSdk5],
    ["ai-sdk-6", aiSdk6],
    ["ai-sdk-6-stream", aiSdk6Stream],
    ["ai-sdk-7", aiSdk7],
    ["langfuse-5", langfuse],
    ["openinference-0.1", openinference],
    ["openllmetry-0.38", openllmetry],
    ["pydantic-ai-2", pydanticAi],
    ["strands-1", strands],
    ["strands-1-latest", strandsLatest],
  ])("finds every attribute with something said in it, also in events: %s", (_, fixture) => {
    const spans = spansOf(fixture);
    const inside = (s: Span) => [s, ...(s.events ?? [])].flatMap((x) => x.attributes);
    const missed = spans.flatMap((s) =>
      inside(s)
        .filter(([k, v]) => said.test(v) && !contentOf(s).has(k))
        .map(([k]) => k),
    );
    expect(missed).toEqual([]);
    expect(spans.some((s) => contentOf(s).size)).toBe(true);
    // What Auxin itself reads of a span, texts aside, is worth seeing at once.
    const wanted = /(model|name|role|type|kind|reasons?|(input|output|prompt|completion)_tokens|[._]id)$/;
    const read = spans.flatMap((s) => [...contentOf(s)].filter((k) => wanted.test(k)));
    expect(read).toEqual([]);
  });

  it("knows an AI library by its events as well, and hides nothing that an error says", () => {
    const event = (name: string, attributes: Record<string, string>) => ({ name, timeMs: 0, attributes: Object.entries(attributes) });
    const exception = event("exception", { "exception.type": "Error", "exception.message": "no", "exception.stacktrace": "Error: no" });
    const events = [event("gen_ai.user.message", { role: "user", content: QUESTION }), exception];
    expect(contentOf({ ...span({ note: "x" }), events })).toEqual(new Set(["note", "content"]));
    expect(contentOf({ ...span({ note: "x" }), events: [exception] })).toEqual(new Set());
  });

  /** Whether an attribute of this name is hidden in a span of an AI library. */
  const isHidden = (name: string) => contentOf(span({ "gen_ai.operation.name": "chat", [name]: "x" })).has(name);

  // Names from the libraries' conventions and source. The captured runs don't have them, so no real payload backs these.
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
    // Pydantic AI 2.84, also with the names it used before.
    "pydantic_ai.all_messages",
    "final_result",
    "tool_arguments",
    "tool_response",
    "model_request_parameters",
    // ai 7.1 and @ai-sdk/otel 1.0
    "ai.decision.state",
    "ai.decision.answers",
    "ai.extraction.fields",
    "ai.documents",
    "ai.response.files",
    "ai.schema.description",
    "ai.settings.context.name",
    // OpenInference: openinference-semantic-conventions 0.1.48, -openai-agents 2.9
    "embedding.text",
    "input.audio.transcript",
    "message_content.encrypted_content",
    "metadata",
    "tool.parameters",
    // OpenLLMetry 0.64: opentelemetry-semantic-conventions-ai 0.5, -crewai, -llamaindex, traceloop-sdk
    "crewai.agent.backstory",
    "crewai.task.expected_output",
    "gen_ai.completion.tool.result",
    "gen_ai.guardrail.input",
    "mcp.request.argument",
    "mcp.response.value",
    "tool.arguments",
    "traceloop.prompt.template_variables.name",
    // opentelemetry-util-genai 1.4, -openai-agents-v2 0.1
    "gen_ai.evaluation.explanation",
    "gen_ai.prompt.variables",
    "gen_ai.speech.input_text",
    "gen_ai.transcription.text",
    // langfuse 5.3
    "langfuse.experiment.item.expected_output",
    // google-adk 2.17
    "gcp.vertex.agent.llm_request",
    "gcp.vertex.agent.llm_response",
    "gcp.vertex.agent.tool_call_args",
    // @mastra/otel-exporter 1.7
    "mastra.workflow_step.output",
    // Ones that nobody has thought of yet, also when the last capital of a name would be harmless by itself.
    "acme.last_words",
    "app.promptJSON",
    "ai.response.JSON",
    "acme.answerN",
    "acme.stopP",
  ])("%s is hidden too", (name) => {
    expect(isHidden(name)).toBe(true);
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
    "db.statement",
    "error.type",
    "exception.message",
    "server.address",
    "url.full",
    "agent_name",
    "ai.model.provider",
    "ai.response.finishReason",
    "ai.settings.maxRetries",
    "ai.settings.topK",
    "ai.settings.topP",
    "ai.response.messageID",
    "ai.telemetry.functionId",
    "ai.usage.inputTokenDetails.cacheReadTokens",
    "crewai.agent.role",
    "gen_ai.conversation.id",
    "gen_ai.openai.request.seed",
    "gen_ai.request.max_tokens",
    "gen_ai.request.temperature",
    "gen_ai.request.top_p",
    "gen_ai.openai.request.n",
    "gen_ai.response.finish_reasons",
    "gen_ai.system",
    "langfuse.observation.cost_details",
    "llm.cost.prompt_details.cache_read",
    "llm.token_count.prompt",
    "mcp.method.name",
    "operation.cost",
    "session.id",
    "traceloop.entity.path",
    "user.id",
  ])("%s stays in sight", (name) => {
    expect(isHidden(name)).toBe(false);
  });

  it("hides nothing in the span of any other library, whatever its names are", () => {
    expect(contentOf(span({ "http.route": "/orders", "orders.note": "ring twice", final_result: "ok" }))).toEqual(new Set());
    // Known by one name, of any of the libraries, also where `aiInfo` sees no agent, model or tool.
    for (const name of ["ai.operationId", "input.value", "traceloop.span.kind", "langfuse.observation.type", "gcp.vertex.agent.event_id"])
      expect(contentOf(span({ [name]: "x", final_result: "42" }))).toContain("final_result");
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
