import { A, B, Code, CodeFile, DocTable, List, Note, P, Sample } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "agents-and-models",
  name: "Agents and models",
  title: "Agents and models",
  lede: "See the model calls, the tools and the tokens behind a request. Prompts and answers stay hidden until you open them.",
  sections: [
    {
      id: "see",
      title: "What you see",
      body: (
        <>
          <P>
            Agents, model calls and tools are steps of the <A to="/docs/trace">journey</A> like any other. What a tool did, such as a query, stands under the
            tool:
          </P>
          <Sample
            name="POST /chat, a sample"
            code={`
support-api   received POST /chat
support-api     order-helper (agent)                    3,900 tokens
support-api       asked claude-sonnet-4-5        1,240 in · 310 out
support-api       used tool search_orders
support-api         read from postgres (SELECT orders)
support-api       asked claude-sonnet-4-5        2,180 in · 170 out
`}
          />
          <List
            items={[
              "An agent's line adds up its model calls. The header adds up the whole request. A plus sign means that a call didn't report its part.",
              "The cost shows if the SDK reports one. Auxin has no price list and doesn't guess.",
              <>
                Open a model call for its provider, why it stopped, and its <B>Prompt</B> and <B>Answer</B>, each behind a click.
              </>,
            ]}
          />
        </>
      ),
      find: "llm ai gpt claude openai anthropic tokens cost tool calls",
    },
    {
      id: "libraries",
      title: "Which libraries it reads",
      body: (
        <>
          <P>
            The service needs to <A to="/docs/opentelemetry">send its traces to Auxin</A>. These name their spans in a way Auxin understands:
          </P>
          <DocTable
            head={["Library", "How it is switched on", "Tried with"]}
            rows={[
              [
                "AI SDK 4 to 6",
                <>
                  <Code>experimental_telemetry</Code> in each call, see below
                </>,
                "4.3, 5.0, 6.0",
              ],
              [
                "AI SDK 7",
                <>
                  The package <Code>@ai-sdk/otel</Code>
                </>,
                "7.1",
              ],
              ["Langfuse", <A to="#langfuse">A switch in Auxin</A>, "Python SDK 5.3"],
              ["OpenInference", "Its instrumentation for your library", "0.1, for OpenAI"],
              ["OpenLLMetry", "Its instrumentation for your library", "0.38, for OpenAI"],
              ["Pydantic AI", "Its own instrumentation", "2.84"],
              ["Strands Agents", "Its own telemetry", "1.71"],
            ]}
          />
          <P>
            Others work if they follow OpenTelemetry's names for generative AI (<Code>gen_ai.*</Code>). For the AI SDK (npm <Code>ai</Code>) before version 7:
          </P>
          <CodeFile
            name="A call that reports itself"
            code={`
const { text } = await generateText({
  model,
  prompt,
  tools,
  experimental_telemetry: { isEnabled: true, functionId: "order-helper" },
});
`}
          />
          <P>
            <Code>functionId</Code> is the name the agent gets in Auxin.
          </P>
        </>
      ),
      find: "vercel ai sdk openinference arize phoenix traceloop openllmetry pydantic strands genai semantic conventions langchain",
    },
    {
      id: "langfuse",
      title: "Langfuse",
      // The app's tests read this file: both switches have to go by the app's names, with the SDK they need (src/components/langfuse-switch.test.tsx).
      body: (
        <>
          <P>
            A service that uses the Langfuse SDK has a switch for it in its settings. Without Langfuse keys, that is <B>Receive Langfuse traces in Auxin</B>,
            and you need no Langfuse server. With keys, it is <B>Also show this service's Langfuse traces in Auxin</B>, and they still go to your Langfuse. Both
            need the Python SDK 3 or later, or <Code>@langfuse/otel</Code> for JavaScript.
          </P>
          <DocTable
            head={["Your service has", "With the switch on"]}
            rows={[
              [
                "No keys",
                <>
                  It starts with Auxin's address as <Code>LANGFUSE_BASE_URL</Code> and with placeholder keys, so its traces come here and nowhere else.
                </>,
              ],
              [
                "Keys of its own",
                "It starts with a local address of Auxin's. All it sends to Langfuse passes through there unchanged, prompts and scores too, and Auxin shows the traces among it.",
              ],
            ]}
          />
          <P>
            Both are off until you turn them on. An address that is written in the service's code can't be changed from outside, so the switch has no effect
            there. With <A to="/docs/auxin-command#run">auxin run</A> only the first one works.
          </P>
          <P>
            To try the first one, copy the example <A to="/examples/watch-an-agent">Watch an agent work</A>. It needs no account and no key.
          </P>
        </>
      ),
      find: "langfuse LANGFUSE_HOST LANGFUSE_BASE_URL self-hosted cloud keys",
    },
    {
      id: "prompts",
      title: "Where prompts go",
      body: (
        <>
          <P>
            Prompts, answers and what goes in and out of tools are kept in memory only. They are never written into run history from a trace, and they are gone
            when you quit. Each text is cut at 16 KB.
          </P>
          <Note>If your endpoint returns the answer in its response, that response is saved with the run, like any other.</Note>
        </>
      ),
      find: "privacy sensitive data",
    },
  ],
};
