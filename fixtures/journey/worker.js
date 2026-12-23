// "worker": reads every queue "api" writes to. What it does with a job is one command in Redis.
const { ReceiveMessageCommand, SQSClient, DeleteMessageCommand } = require("@aws-sdk/client-sqs");
const { context, propagation } = require("@opentelemetry/api");
const amqp = require("amqplib");
const { Worker } = require("bullmq");
const { BullMQOtel } = require("bullmq-otel");
const Redis = require("ioredis");
const { Kafka } = require("kafkajs");
const { createClient } = require("redis");

const { REDIS_URL, AMQP_URL, KAFKA_BROKER, SQS_URL } = process.env;
const redis = new Redis(REDIS_URL);
const handle = (job) => redis.set(`done:${job.id}`, "yes");

async function readList() {
  const reader = new Redis(REDIS_URL);
  for (;;) {
    const [, text] = await reader.brpop("jobs", 0);
    const job = JSON.parse(text);
    // Without the lines in "api" there is no trace in the job, and this changes nothing.
    await context.with(propagation.extract(context.active(), job.trace), () => handle(job));
  }
}

async function readListWithNodeRedis() {
  const reader = await createClient({ url: REDIS_URL }).connect();
  for (;;) {
    const { element } = await reader.brPop("node-redis-jobs", 0);
    await handle(JSON.parse(element));
  }
}

async function readSqs(queue, work) {
  const sqs = new SQSClient({});
  const QueueUrl = `${SQS_URL}/${queue}`;
  for (;;) {
    const { Messages = [] } = await sqs.send(new ReceiveMessageCommand({ QueueUrl, WaitTimeSeconds: 1 }));
    for (const message of Messages) {
      await work(message);
      await sqs.send(new DeleteMessageCommand({ QueueUrl, ReceiptHandle: message.ReceiptHandle }));
    }
  }
}

async function main() {
  const connection = { url: REDIS_URL };
  const telemetry = new BullMQOtel();
  const handleJob = async (job) => {
    if (job.name === "flaky" && !job.attemptsMade) throw new Error("The mail server is away");
    await handle(job.data);
  };
  const workers = [
    new Worker("emails", handleJob, { connection }),
    new Worker("emails-half-traced", handleJob, { connection }),
    new Worker("emails-traced", handleJob, { connection, telemetry }),
  ];
  await Promise.all(workers.map((w) => w.waitUntilReady()));

  const channel = await (await amqp.connect(AMQP_URL)).createChannel();
  await channel.assertQueue("emails");
  await channel.consume("emails", async (message) => {
    await handle(JSON.parse(message.content));
    channel.ack(message);
  });

  const kafka = new Kafka({ brokers: [KAFKA_BROKER], logLevel: 1 });
  const each = {
    emails: { eachMessage: ({ message }) => handle(JSON.parse(message.value)) },
    "emails-batch": { eachBatch: async ({ batch }) => void (await Promise.all(batch.messages.map((m) => handle(JSON.parse(m.value))))) },
  };
  for (const [topic, how] of Object.entries(each)) {
    const consumer = kafka.consumer({ groupId: topic });
    const joined = new Promise((done) => consumer.on(consumer.events.GROUP_JOIN, done));
    await consumer.connect();
    await consumer.subscribe({ topic, fromBeginning: true });
    await consumer.run(how);
    await joined;
  }

  void readList();
  void readListWithNodeRedis();
  const handleMessage = (message) => handle(JSON.parse(message.Body));
  void readSqs("emails", handleMessage);
  void readSqs("emails-continued", async (message) => {
    const trace = { traceparent: message.MessageAttributes?.traceparent?.StringValue };
    await context.with(propagation.extract(context.active(), trace), () => handleMessage(message));
  });
  console.log("ready");
}
main();
