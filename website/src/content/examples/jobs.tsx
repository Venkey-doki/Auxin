import { A, B, Code, CodeFile, Commands, DocTable, Note, P, Terminal } from "@/components/doc";
import type { Example } from "./types";
import apiPackage from "./files/jobs/api.package.json?raw";
import api from "./files/jobs/api.server.js?raw";
import compose from "./files/jobs/compose.yaml?raw";
import flow from "./files/jobs/order-emails.flow.json?raw";
import workerPackage from "./files/jobs/worker.package.json?raw";
import worker from "./files/jobs/worker.worker.js?raw";

export const example: Example = {
  slug: "follow-a-job",
  title: "Follow a job through Redis and a worker",
  sentence: "An order is answered at once, and its email is sent later by a BullMQ worker. See both as one request, with the time the job waited.",
  uses: [
    { name: "Node API", color: "#7aa2f7" },
    { name: "BullMQ", color: "#a9b8d6", queue: true },
    { name: "worker", color: "#e0b46c" },
    { name: "Redis", color: "#f08a9b" },
  ],
  needs: "Docker and Node 22.15 or newer",
  lede: "The API answers in milliseconds and leaves the email to a worker. With OpenTelemetry in both, Auxin shows the whole way as one request, and how long the job lay in the queue.",
  have: [
    "An API that puts jobs into a BullMQ queue, and a worker that takes them out. Both send OpenTelemetry traces.",
    "A flow that places one order, then two at the same moment.",
    "The journey of each order, with the wait in the queue in milliseconds.",
  ],
  steps: [
    {
      id: "redis",
      title: "The folder and Redis",
      brings: ["redis"],
      body: (
        <>
          <Commands lines={["mkdir -p jobs/api jobs/worker jobs/.auxin/flows", "cd jobs"]} />
          <P>BullMQ keeps its queues in Redis. A compose file brings one:</P>
          <CodeFile name="jobs/compose.yaml" code={compose} />
        </>
      ),
    },
    {
      id: "api",
      title: "The API that adds jobs",
      brings: ["api", "queue"],
      body: (
        <>
          <P>Two of its packages are for the queue, and three for the traces:</P>
          <DocTable
            head={["Package", "What it is for"]}
            first="even"
            rows={[
              [
                <>
                  <Code>bullmq</Code> and <Code>ioredis</Code>
                </>,
                "The queue. BullMQ 6 doesn't bring ioredis itself, so you install it too.",
              ],
              [<Code>@opentelemetry/auto-instrumentations-node</Code>, "Makes the spans for HTTP and Redis, without a line in your code."],
              [<Code>@opentelemetry/api</Code>, "What the other two share."],
              [<Code>bullmq-otel</Code>, "Lets a job carry the trace of the request that added it."],
            ]}
          />
          <CodeFile name="jobs/api/package.json" code={apiPackage} />
          <P>
            The start command loads OpenTelemetry before your code: that is what <Code>-r</Code> does. In the code itself, <Code>telemetry</Code> is the only
            word about tracing.
          </P>
          <CodeFile name="jobs/api/server.js" code={api} />
        </>
      ),
    },
    {
      id: "worker",
      title: "The worker that takes them",
      brings: ["worker"],
      body: (
        <>
          <P>
            It needs the <Code>telemetry</Code> option as well. With it on one side only, the trail ends at the queue. An email takes 400 ms here, and the
            worker sends one at a time.
          </P>
          <CodeFile name="jobs/worker/package.json" code={workerPackage} />
          <CodeFile name="jobs/worker/worker.js" code={worker} />
          <Commands lines={["(cd api && npm install)", "(cd worker && npm install)"]} />
        </>
      ),
    },
    {
      id: "switches",
      title: "Two switches in Auxin",
      body: (
        <>
          <P>
            Open the <Code>jobs</Code> folder in Auxin. In the settings of <Code>api</Code> and <Code>worker</Code> there are two switches for traces:
          </P>
          <DocTable
            head={["Switch", "What to do"]}
            first="even"
            rows={[
              ["Send OpenTelemetry traces to Auxin", "Nothing. It is on, because Auxin found the packages. The services are told where to send their spans."],
              ["Show steps while they run", "Turn it on for the worker if you like. A step then shows while it is going on, and not only once it has ended."],
            ]}
          />
          <P>
            Then make a group called Emails with <Code>jobs</Code>, <Code>worker</Code> and <Code>api</Code>, and set its <B>Start order</B> to <B>In order</B>.
            For <Code>jobs</Code>, which is the compose file, choose <B>log says</B> <Code>Ready to accept connections</Code>. For <Code>worker</Code>, choose{" "}
            <B>log says</B> <Code>waiting for emails</Code>. The first example <A to="/examples/start-a-small-shop#group">shows how</A>.
          </P>
          <Note title="A warning you can ignore">
            <Code>MetadataLookupWarning</Code> in a log means that OpenTelemetry asked whether this machine is in a cloud. To stop that, add the variable{" "}
            <Code>OTEL_NODE_RESOURCE_DETECTORS</Code> with the value <Code>env,host,os,process</Code>.
          </Note>
        </>
      ),
    },
    {
      id: "flow",
      title: "Three orders",
      body: (
        <>
          <P>One order alone, then two at the same moment, so that one of them has to wait for the other.</P>
          <CodeFile name="jobs/.auxin/flows/order-emails.flow.json" code={flow} />
          <P>
            Press <B>Start all</B> in the group, open <B>Order emails</B> under <B>Flows</B>, and press <B>Run flow</B>.
          </P>
        </>
      ),
    },
    {
      id: "journey",
      title: "What the journey shows",
      body: (
        <>
          <P>
            All three were answered within milliseconds. Open <B>Cleo's order</B> and its <B>Trace</B> tab for what came after. In a terminal,{" "}
            <Code>--wait</Code> stays until the emails are out and prints the same:
          </P>
          <Terminal
            command={`auxin flow run "Order emails" --wait`}
            prints={`
✓ One order  202  23 ms
✓ Ben's order  202  3 ms
✓ Cleo's order  202  3 ms

One order
  ✓ api     received POST /orders  14 ms
  ✓ api     sent a message to "emails" (BullMQ)  5 ms
  ⋯ api     waited 2 ms in "emails"
  ✓ worker  picked up a message from "emails" (BullMQ)  415 ms
  ✓ worker  stored email:1 in redis  3 ms

Ben's order
  ✓ api     received POST /orders  2 ms
  ✓ api     sent a message to "emails" (BullMQ)  1 ms
  ⋯ api     waited 412 ms in "emails"
  ✓ worker  picked up a message from "emails" (BullMQ)  407 ms
  ✓ worker  stored email:2 in redis  2 ms

Cleo's order
  ✓ api     received POST /orders  1 ms
  ✓ api     sent a message to "emails" (BullMQ)  1 ms
  ⋯ api     waited 819 ms in "emails"
  ✓ worker  picked up a message from "emails" (BullMQ)  408 ms
  ✓ worker  stored email:3 in redis  3 ms

Order emails passed.
`}
          />
          <P>
            Read the three waits. The first job was taken at once. Ben's lay there until the first email was out, and Cleo's until Ben's was too. Each email
            took the same time to send: what made Cleo's late was the queue.
          </P>
          <P>
            Now give the <Code>Worker</Code> one more option, <Code>concurrency: 3</Code>, restart it, and run the flow again. The waits are gone.
          </P>
        </>
      ),
    },
  ],
  places: [
    { id: "api", name: "api", about: "Node, port 4000", kind: "service", color: "#7aa2f7", at: [64, 15], label: "right" },
    { id: "queue", name: "emails", about: "a BullMQ queue", kind: "queue", color: "#a9b8d6", at: [32, 41], label: "left" },
    { id: "worker", name: "worker", about: "one job at a time", kind: "service", color: "#e0b46c", at: [66, 65], label: "right" },
    { id: "redis", name: "redis", about: "holds the queue", kind: "service", color: "#f08a9b", at: [34, 87], label: "left" },
  ],
  way: [
    [52, -6],
    {
      to: "api",
      prints: [
        { who: "api", did: "received POST /orders", ms: 1 },
        { who: "api", did: "sent a message to “emails” (BullMQ)", ms: 1 },
      ],
    },
    { to: "queue", waits: { ms: 819, print: { who: "api", did: "waited 819 ms in “emails”" } } },
    { to: "worker", prints: [{ who: "worker", did: "picked up a message from “emails” (BullMQ)", ms: 408 }] },
    { to: "redis", prints: [{ who: "worker", did: "stored email:3 in redis", ms: 3 }] },
  ],
  send: "Watch an order go through",
};
