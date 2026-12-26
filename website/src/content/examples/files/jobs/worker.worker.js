const { setTimeout: sleep } = require("node:timers/promises");
const { Worker } = require("bullmq");
const { BullMQOtel } = require("bullmq-otel");
const Redis = require("ioredis");

const url = process.env.REDIS_URL ?? "redis://localhost:6379";
const redis = new Redis(url);

async function sendEmail(job) {
  if (!job.data.to) throw new Error("This order has no email address");
  await sleep(400); // A real one would talk to a mail server here.
  await redis.set(`email:${job.id}`, "sent");
  console.log(`sent email ${job.id}`);
}

// One email at a time, so that some have to wait.
const options = { connection: { url }, telemetry: new BullMQOtel() };
const worker = new Worker("emails", sendEmail, options);
worker.on("failed", (job, error) => console.log(`email ${job.id}: ${error.message}`));
worker.waitUntilReady().then(() => console.log("waiting for emails"));

// OpenTelemetry sends its last spans on SIGTERM, but keeps the program running.
process.once("SIGTERM", () => setTimeout(process.exit, 1000));
