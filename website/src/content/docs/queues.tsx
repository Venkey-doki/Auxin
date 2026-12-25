import { A, Code, CodeFile, Commands, DocTable, H3, List, P } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "queues",
  name: "Queues and workers",
  title: "Follow a request through a queue",
  lede: "Some queue libraries carry a request's trace to the worker by themselves, others need a line or two. Here is which, and the lines.",
  intro: (
    <P>
      Both sides need <A to="/docs/opentelemetry">OpenTelemetry</A> first: the service that sends the message and the worker that reads it. Then Auxin shows the
      message, how long it waited, who picked it up and what the worker did with it, all under the request that caused it.
    </P>
  ),
  sections: [
    {
      id: "libraries",
      title: "Which libraries need what",
      body: (
        <>
          <P>We tried these with the real libraries and brokers, in the versions named.</P>
          <DocTable
            head={["Queue", "What to do", "Tried with"]}
            rows={[
              ["RabbitMQ, Node", "Nothing", <Code>amqplib 2.4.4</Code>],
              ["Kafka, Node", "Nothing, for single messages and for batches", <Code>kafkajs 2.2.4</Code>],
              ["Celery", "Nothing, over Redis and over RabbitMQ", <Code>celery 5.7.0</Code>],
              ["SQS, Python", <A to="#sqs">One package</A>, <Code>boto3 1.45.7</Code>],
              ["SQS, Node", <A to="#sqs">A few lines in the worker</A>, <Code>@aws-sdk/client-sqs 3.1196.0</Code>],
              ["BullMQ", <A to="#bullmq">An option on the queue and on the worker</A>, <Code>bullmq 6.9.1</Code>],
              ["A Redis list", <A to="#redis-list">A few lines on both sides</A>, <Code>ioredis 6.2.0, redis-py 8.2.1</Code>],
            ]}
          />
          <P>
            Kafka was tried with Redpanda, and SQS with a local stand-in, not with Amazon's. <Code>@confluentinc/kafka-javascript</Code> isn't covered by
            OpenTelemetry's Node packages as far as we know, so don't expect its messages to show.
          </P>
        </>
      ),
      find: "message broker rabbitmq amqplib kafka kafkajs celery sqs bullmq redis confluent job background",
    },
    {
      id: "bullmq",
      title: "BullMQ",
      body: (
        <>
          <P>BullMQ passes the trace on only if you give it its telemetry option, on both sides.</P>
          <Commands lines={["npm install bullmq-otel"]} label="Copy command" />
          <CodeFile
            name="Where jobs are added, and in the worker"
            code={`
import { Queue, Worker } from "bullmq";
import { BullMQOtel } from "bullmq-otel";

const telemetry = new BullMQOtel();
const emails = new Queue("emails", { connection, telemetry });
const worker = new Worker("emails", handleJob, { connection, telemetry });
`}
          />
          <P>
            With neither, a job shows only as a Redis command. With the option on the queue alone, the message shows, but as{" "}
            <Code>nobody seen picking it up yet</Code>.
          </P>
          <P>
            <A to="/examples/follow-a-job">Follow a job through Redis and a worker</A> is a whole example of it, with an API and a worker to copy.
          </P>
        </>
      ),
      find: "bull redis queue telemetry bullmq-otel",
    },
    {
      id: "redis-list",
      title: "A Redis list",
      body: (
        <>
          <P>
            A list that one service pushes to and another pops from has no place for a trace. Put it into the item yourself, and take it out again. The package{" "}
            <Code>@opentelemetry/api</Code> or <Code>opentelemetry-api</Code> is there already if the service sends traces.
          </P>
          <H3>Node</H3>
          <CodeFile
            name="Where the job is added"
            code={`
import { context, propagation } from "@opentelemetry/api";

const trace = {};
propagation.inject(context.active(), trace);
await redis.lpush("jobs", JSON.stringify({ ...job, trace }));
`}
          />
          <CodeFile
            name="Where it is handled"
            code={`
import { context, propagation } from "@opentelemetry/api";

const [, item] = await redis.brpop("jobs", 0);
const job = JSON.parse(item);
await context.with(propagation.extract(context.active(), job.trace), () =>
  handle(job),
);
`}
          />
          <H3>Python</H3>
          <CodeFile
            name="Where the job is added"
            code={`
from opentelemetry import propagate

trace = {}
propagate.inject(trace)
redis.lpush("jobs", json.dumps({**job, "trace": trace}))
`}
          />
          <CodeFile
            name="Where it is handled"
            code={`
from opentelemetry import context, propagate

token = context.attach(propagate.extract(job.get("trace", {})))
try:
    handle(job)
finally:
    context.detach(token)
`}
          />
          <P>If the worker puts work on another list, add the trace there in the same way.</P>
        </>
      ),
      find: "lpush brpop ioredis redis-py propagate inject extract context",
    },
    {
      id: "sqs",
      title: "Amazon SQS",
      body: (
        <>
          <H3>Python</H3>
          <P>
            Sending carries the trace once this package is there. <Code>opentelemetry-bootstrap -a install</Code> installs it if it finds boto3.
          </P>
          <Commands lines={["pip install opentelemetry-instrumentation-boto3sqs"]} label="Copy command" />
          <H3>Node</H3>
          <P>Sending and receiving show without a change. For the work that follows, tell OpenTelemetry which message it is for:</P>
          <CodeFile
            name="In the worker, for each message"
            code={`
import { context, propagation } from "@opentelemetry/api";

const trace = { traceparent: message.MessageAttributes?.traceparent?.StringValue };
await context.with(propagation.extract(context.active(), trace), () =>
  handleMessage(message),
);
`}
          />
          <P>
            <A to="/examples/follow-a-message">Follow a message through SQS</A> has both services, and a queue on your own machine.
          </P>
        </>
      ),
      find: "aws boto3 localstack sns",
    },
    {
      id: "read",
      title: "What Auxin says about a message",
      body: (
        <DocTable
          first="even"
          head={["Line", "Meaning"]}
          rows={[
            [<Code>sent a message to "emails" (RabbitMQ)</Code>, "The service put it into the queue"],
            [<Code>waited 210 ms in "emails"</Code>, "How long it lay there before somebody read it"],
            [<Code>picked up a message from "emails" (RabbitMQ)</Code>, "A worker read it. What it did follows below."],
            [<Code>nobody seen picking it up yet</Code>, "No service has reported reading it. Its reader may be stopped, or may send no traces."],
          ]}
        />
      ),
      find: "unread stuck waiting retry attempt",
    },
    {
      id: "fail",
      title: "Fail a run when a worker fails",
      body: (
        <>
          <P>
            A response can be fine while the worker behind it fails. <Code>auxin flow run Checkout --wait</Code> waits for that work and exits with 1 if it
            failed.
          </P>
          <List
            items={[
              "The last attempt counts. A message that failed first and worked when it was tried again is fine.",
              "A message nobody was seen picking up isn't a failure.",
              <>It knows only what the traces show. A Node worker that reads SQS doesn't report whether its work went well.</>,
            ]}
          />
          <P>
            <A to="/docs/scripts">Scripts and agents</A> has the details. In the app, the journey marks the failed step; the flow's own result goes by the
            responses.
          </P>
        </>
      ),
      find: "--wait dead letter retry failed job",
    },
  ],
};
