const express = require("express");
const { Queue } = require("bullmq");
const { BullMQOtel } = require("bullmq-otel");

const connection = { url: process.env.REDIS_URL ?? "redis://localhost:6379" };
const emails = new Queue("emails", { connection, telemetry: new BullMQOtel() });

const retry = { attempts: 2, backoff: 500 };

const app = express();
app.use(express.json());

app.post("/orders", async (req, res) => {
  const job = await emails.add("confirm-order", { to: req.body.email }, retry);
  console.log(`queued email ${job.id}`);
  res.status(202).json({ emailId: job.id });
});

const port = process.env.PORT ?? 4000;
app.listen(port, (error) => {
  if (error) throw error;
  console.log(`listening on http://localhost:${port}`);
});

// OpenTelemetry sends its last spans on SIGTERM, but keeps the program running.
process.once("SIGTERM", () => setTimeout(process.exit, 1000));
