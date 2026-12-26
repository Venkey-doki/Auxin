const { setTimeout: sleep } = require("node:timers/promises");
const aws = require("@aws-sdk/client-sqs");
const { context, propagation, trace } = require("@opentelemetry/api");

const API = process.env.API_URL ?? "http://localhost:4000";
const sqs = new aws.SQSClient({
  endpoint: process.env.SQS_URL ?? "http://localhost:4566",
  region: "us-east-1",
  // LocalStack takes any key.
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

const tracer = trace.getTracer("worker");

async function handleMessage(message) {
  const { id } = JSON.parse(message.Body);
  await sleep(300); // Packing takes a moment.
  const res = await fetch(`${API}/orders/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "packed" }),
  });
  if (!res.ok) throw new Error(`The api answered ${res.status}`);
  console.log(`packed ${id}`);
}

async function start() {
  const { QueueUrl } = await sqs.send(new aws.CreateQueueCommand({ QueueName: "orders" }));
  console.log("waiting for orders");
  for (;;) {
    const poll = new aws.ReceiveMessageCommand({ QueueUrl, WaitTimeSeconds: 10 });
    const { Messages = [] } = await sqs.send(poll);
    for (const message of Messages) {
      const { ReceiptHandle, MessageAttributes } = message;
      // The message carries the trace of the request that sent it.
      // The work goes on with that trace, in a step of its own.
      const traceparent = MessageAttributes?.traceparent?.StringValue;
      const sender = propagation.extract(context.active(), { traceparent });
      const work = (step) => handleMessage(message).finally(() => step.end());
      await tracer.startActiveSpan("pack the order", {}, sender, work);
      await sqs.send(new aws.DeleteMessageCommand({ QueueUrl, ReceiptHandle }));
    }
  }
}
start();

// OpenTelemetry sends its last spans on SIGTERM, but keeps the program running.
process.once("SIGTERM", () => setTimeout(process.exit, 1000));
