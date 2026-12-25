import { A, B, Code, CodeFile, Commands, DocTable, H3, Note, P, Terminal } from "@/components/doc";
import type { Example } from "./types";
import apiPackage from "./files/orders-sqs/api.package.json?raw";
import api from "./files/orders-sqs/api.server.js?raw";
import compose from "./files/orders-sqs/compose.yaml?raw";
import flow from "./files/orders-sqs/pack-an-order.flow.json?raw";
import workerPackage from "./files/orders-sqs/worker.package.json?raw";
import worker from "./files/orders-sqs/worker.worker.js?raw";

export const example: Example = {
  slug: "follow-a-message",
  title: "Follow a message through SQS",
  sentence: "LocalStack stands in for Amazon. A worker polls the queue, and a few lines keep its work part of the request that sent the message.",
  uses: [
    { name: "Node API", color: "#7aa2f7" },
    { name: "SQS", color: "#a9b8d6", queue: true },
    { name: "worker", color: "#e0b46c" },
    { name: "LocalStack", color: "#9fd36c" },
  ],
  needs: "Docker and Node 22.15 or newer",
  lede: "A message in SQS can carry the trace of the request that sent it. In Node, the worker has to pick that trace up itself. Here is how, with LocalStack in place of Amazon.",
  have: [
    "An SQS queue on your own machine, an API that sends to it, and a worker that polls it.",
    "The lines that tie the worker's own work to the request.",
    "A flow that places an order and waits until the worker has packed it.",
  ],
  steps: [
    {
      id: "localstack",
      title: "A queue on your machine",
      brings: ["queue"],
      body: (
        <>
          <Commands lines={["mkdir -p orders-sqs/api orders-sqs/worker orders-sqs/.auxin/flows", "cd orders-sqs"]} />
          <CodeFile name="orders-sqs/compose.yaml" code={compose} />
          <Note title="Why this version">Later images of LocalStack ask for an account and a token. 4.14.0 is the last one that starts without.</Note>
        </>
      ),
    },
    {
      id: "api",
      title: "The API that sends",
      brings: ["api"],
      body: (
        <>
          <P>
            It creates the queue when it starts, puts each order into it, and lets the worker report back. The trace travels by itself: OpenTelemetry adds it to
            each message as an attribute called <Code>traceparent</Code>.
          </P>
          <CodeFile name="orders-sqs/api/package.json" code={apiPackage} />
          <CodeFile name="orders-sqs/api/server.js" code={api} />
        </>
      ),
    },
    {
      id: "worker",
      title: "The worker that polls",
      brings: ["worker"],
      body: (
        <>
          <P>
            It asks for messages again and again, and waits up to ten seconds each time. Look at the inner loop: it reads <Code>traceparent</Code> from the
            message and does the work in a step called <Code>pack the order</Code> that belongs to the sender's trace.
          </P>
          <CodeFile name="orders-sqs/worker/package.json" code={workerPackage} />
          <CodeFile name="orders-sqs/worker/worker.js" code={worker} />
          <Commands lines={["(cd api && npm install)", "(cd worker && npm install)"]} />
          <H3>Without those lines</H3>
          <P>
            The journey stops at <Code>picked up a message</Code>. Auxin says so under that step, and shows the lines that are missing:
          </P>
          <CodeFile
            name="Trace"
            copy={false}
            code={`
In Node, OpenTelemetry ties only the receiving of an SQS message
to the request, so the work that follows isn't shown.
`}
          />
        </>
      ),
    },
    {
      id: "order",
      title: "Start them in order",
      body: (
        <>
          <P>
            Open the <Code>orders-sqs</Code> folder in Auxin and make a group called Orders with all three services. Under <B>Start order</B>, choose{" "}
            <B>In order</B> and these rules:
          </P>
          <DocTable
            head={["Service", "Ready when"]}
            rows={[
              [
                "orders-sqs",
                <>
                  <B>log says</B> <Code>Ready.</Code>, with the full stop. LocalStack prints it once it takes requests.
                </>,
              ],
              ["api", <B>automatic</B>],
              [
                "worker",
                <>
                  <B>log says</B> <Code>waiting for orders</Code>
                </>,
              ],
            ]}
          />
          <P>
            <B>Send OpenTelemetry traces to Auxin</B> is on for both services, because their <Code>package.json</Code> names the packages.
          </P>
        </>
      ),
    },
    {
      id: "flow",
      title: "Send an order through",
      body: (
        <>
          <CodeFile name="orders-sqs/.auxin/flows/pack-an-order.flow.json" code={flow} />
          <P>
            Press <B>Start all</B>, then run <B>Pack an order</B>. The <B>Trace</B> tab of the first request, or <Code>--wait</Code> in a terminal, shows the
            way from the API through the queue to the worker, and back to the API when the order is packed:
          </P>
          <Terminal
            command={`auxin flow run "Pack an order" --wait`}
            prints={`
✓ Place an order  202  23 ms
✓ Wait until it is packed  200  3 ms

Place an order
  ✓ api     received POST /orders  14 ms
  ✓ api     sent a message to "orders" (SQS)  5 ms
  ✓ worker  picked up a message from "orders" (SQS)  1 ms
  ✓ worker  pack the order  313 ms
  ✓ api     received PATCH /orders/:id  1 ms

Wait until it is packed
  ✓ api  received GET /orders/:id  1 ms
  ✓ api  received GET /orders/:id  1 ms

Pack an order passed.
`}
          />
          <P>
            On the <B>Traces</B> screen you also find the polls that came back empty. They say <Code>asked "orders" (SQS) for messages, got none</Code>, and
            belong to no request.
          </P>
        </>
      ),
    },
    {
      id: "tested",
      title: "What we tried, and what we didn't",
      body: (
        <>
          <P>
            These services and this flow were run with LocalStack 4.14.0 on a Mac: its program itself, not its container. Auxin's own tests use goaws, another
            stand-in for SQS. Neither has been tried with Amazon's own service.
          </P>
          <P>
            In Python you need no such lines. With <Code>opentelemetry-instrumentation-boto3sqs</Code> installed, the work on a message joins the request by
            itself. <A to="/docs/opentelemetry#python">How to set up Python</A> is in the docs.
          </P>
        </>
      ),
    },
  ],
  places: [
    { id: "api", name: "api", about: "Node, port 4000", kind: "service", color: "#7aa2f7", at: [36, 16], label: "right" },
    { id: "queue", name: "orders", about: "SQS in LocalStack", kind: "queue", color: "#a9b8d6", at: [57, 47], label: "right" },
    { id: "worker", name: "worker", about: "polls the queue", kind: "service", color: "#e0b46c", at: [38, 82], label: "below" },
  ],
  way: [
    [42, -6],
    {
      to: "api",
      prints: [
        { who: "api", did: "received POST /orders", ms: 14 },
        { who: "api", did: "sent a message to “orders” (SQS)", ms: 5 },
      ],
    },
    [46, 31],
    { to: "queue" },
    {
      to: "worker",
      prints: [
        { who: "worker", did: "picked up a message from “orders” (SQS)", ms: 1 },
        { who: "worker", did: "pack the order", ms: 313 },
      ],
    },
    [14, 62],
    [15, 34],
    { to: "api", prints: [{ who: "api", did: "received PATCH /orders/:id", ms: 1 }] },
  ],
  send: "Watch an order go through",
};
