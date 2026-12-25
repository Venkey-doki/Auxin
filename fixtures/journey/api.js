// "api": POST /<case> hands one job to the worker, through the queue the case is named after.
const http = require("node:http");
const { SendMessageCommand, SQSClient } = require("@aws-sdk/client-sqs");
const { context, propagation } = require("@opentelemetry/api");
const amqp = require("amqplib");
const { Queue } = require("bullmq");
const { BullMQOtel } = require("bullmq-otel");
const Redis = require("ioredis");
const { Kafka } = require("kafkajs");
const { createClient } = require("redis");
const { addWithTrace } = require("./list");

const { REDIS_URL, AMQP_URL, KAFKA_BROKER, SQS_URL } = process.env;
const job = { id: 42, to: "ann@example.com" };

async function main() {
  const redis = new Redis(REDIS_URL);
  const nodeRedis = await createClient({ url: REDIS_URL }).connect();
  const connection = { url: REDIS_URL };
  const telemetry = new BullMQOtel();
  const emails = new Queue("emails", { connection });
  const traced = new Queue("emails-traced", { connection, telemetry });
  const halfTraced = new Queue("emails-half-traced", { connection, telemetry });
  const channel = await (await amqp.connect(AMQP_URL)).createChannel();
  const producer = new Kafka({ brokers: [KAFKA_BROKER], logLevel: 1 }).producer();
  await producer.connect();
  const sqs = new SQSClient({});

  const cases = new Map(
    Object.entries({
      "redis-list": () => redis.lpush("jobs", JSON.stringify(job)),
      "redis-list-continued": async () => {
        const trace = {};
        propagation.inject(context.active(), trace);
        await redis.lpush("jobs", JSON.stringify({ ...job, trace }));
      },
      "redis-list-chain": () => addWithTrace(redis, "resize-jobs", job),
      "redis-list-node-redis": () => nodeRedis.lPush("node-redis-jobs", JSON.stringify(job)),
      bullmq: () => emails.add("welcome", job),
      "bullmq-otel": () => traced.add("welcome", job),
      "bullmq-otel-retried": () => traced.add("flaky", job, { attempts: 2, backoff: 300 }),
      "bullmq-otel-failed": () => traced.add("broken", job, { attempts: 2 }),
      "bullmq-otel-queue-only": () => halfTraced.add("welcome", job),
      rabbitmq: () => channel.sendToQueue("emails", Buffer.from(JSON.stringify(job))),
      "rabbitmq-retried": () => channel.publish("shop", "order.placed", Buffer.from(JSON.stringify(job))),
      "rabbitmq-dead-letter": () => channel.sendToQueue("invoices", Buffer.from(JSON.stringify(job))),
      kafka: () => producer.send({ topic: "emails", messages: [{ value: JSON.stringify(job) }] }),
      "kafka-batch": () => producer.send({ topic: "emails-batch", messages: [{ value: JSON.stringify(job) }] }),
      sqs: () => sqs.send(new SendMessageCommand({ QueueUrl: `${SQS_URL}/emails`, MessageBody: JSON.stringify(job) })),
      "sqs-continued": () => sqs.send(new SendMessageCommand({ QueueUrl: `${SQS_URL}/emails-continued`, MessageBody: JSON.stringify(job) })),
    }),
  );

  http
    .createServer(async (req, res) => {
      const send = cases.get(req.url.slice(1));
      if (typeof send !== "function") return res.writeHead(404).end("no such case");
      await send();
      res.end("queued");
    })
    .listen(Number(process.env.PORT), "127.0.0.1", () => console.log("ready"));
}
main();
