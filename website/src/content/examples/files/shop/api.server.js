const express = require("express");
const Redis = require("ioredis");

const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379");
const app = express();
app.use(express.json());

app.post("/orders", async (req, res) => {
  const id = await redis.incr("orders:count");
  await redis.hset(`order:${id}`, { item: req.body.item, status: "new" });
  await redis.lpush("orders:to-pack", id);
  console.log(`order ${id}: ${req.body.item}`);
  res.status(201).json({ id, status: "new" });
});

app.get("/orders/:id", async (req, res) => {
  const order = await redis.hgetall(`order:${req.params.id}`);
  if (!order.item) return res.status(404).json({ error: "There is no such order" });
  res.json({ id: Number(req.params.id), ...order });
});

const port = process.env.PORT ?? 4000;
app.listen(port, (error) => {
  if (error) throw error;
  console.log(`listening on http://localhost:${port}`);
});
