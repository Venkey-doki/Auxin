import { B, Code, P } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "agents-and-models",
  name: "Agents and models",
  title: "Agents and models",
  lede: "See the model calls, the tools and the tokens behind a request.",
  sections: [
    {
      id: "langfuse",
      title: "Langfuse",
      // The app's tests read this file: both switches have to go by the app's names, with the SDK they need (src/components/langfuse-switch.test.tsx).
      body: (
        <P>
          A service that uses the Langfuse SDK has a switch for it in its settings. Without Langfuse keys, that is <B>Receive Langfuse traces in Auxin</B>, and
          you need no Langfuse server. With keys, it is <B>Also show this service's Langfuse traces in Auxin</B>, and they still go to your Langfuse. Both need
          the Python SDK 3 or later, or <Code>@langfuse/otel</Code> for JavaScript.
        </P>
      ),
    },
  ],
};
