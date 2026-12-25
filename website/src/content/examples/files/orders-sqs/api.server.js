const aws = require("@aws-sdk/client-sqs");
const express = require("express");

const sqs = new aws.SQSClient({
  endpoint: process.env.SQS_URL ?? "http://localhost:4566",
  region: "us-east-1",
  // LocalStack takes any key.
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});
const orders = new Map();
let QueueUrl;

const app = express();
app.use(express.json());

app.post("/orders", async (req, res) => {
  const order = { id: `ord_${Date.now()}`, item: req.body.item, status: "queued" };
  orders.set(order.id, order);
  const message = { QueueUrl, MessageBody: JSON.stringify(order) };
  await sqs.send(new aws.SendMessageCommand(message));
  console.log(`queued ${order.id}`);
  res.status(202).json(order);
});

app.patch("/orders/:id", (req, res) => {
  const order = Object.assign(orders.get(req.params.id) ?? {}, req.body);
  console.log(`${req.params.id} is ${order.status}`);
  res.json(order);
});

app.get("/orders/:id", (req, res) => {
  const order = orders.get(req.params.id);
  res.status(order ? 200 : 404).json(order ?? { error: "There is no such order" });
});

async function start() {
  // Answers with the queue's address, also when the queue is there already.
  ({ QueueUrl } = await sqs.send(new aws.CreateQueueCommand({ QueueName: "orders" })));
  const port = process.env.PORT ?? 4000;
  app.listen(port, (error) => {
    if (error) throw error;
    console.log(`listening on http://localhost:${port}`);
  });
}
start();

// OpenTelemetry sends its last spans on SIGTERM, but keeps the program running.
process.once("SIGTERM", () => setTimeout(process.exit, 1000));
