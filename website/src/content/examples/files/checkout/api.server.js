const http = require("node:http");
const { randomBytes } = require("node:crypto");

const MAILER = process.env.MAILER_URL ?? "http://localhost:4100";
const users = { "ann@example.com": "tea-time" };
const sessions = new Map();
const orders = new Map();
const newId = (kind) => `${kind}_${randomBytes(6).toString("hex")}`;

const routes = {
  "POST /login": ({ body }) => {
    const known = body.password && users[body.email] === body.password;
    if (!known) return [401, { error: "Wrong email or password" }];
    const accessToken = newId("session");
    sessions.set(accessToken, body.email);
    return [200, { accessToken }];
  },

  "POST /orders": ({ body, email, requestId }) => {
    if (!email) return [401, { error: "Log in first" }];
    const order = { orderId: newId("ord"), items: body.items, status: "received" };
    orders.set(order.orderId, order);
    console.log(`${requestId} received ${order.orderId}`);
    void sendEmail(order, email, requestId); // The answer doesn't wait for this.
    return [202, order];
  },

  "GET /orders": ({ id, email }) => {
    if (!email) return [401, { error: "Log in first" }];
    const order = orders.get(id);
    return order ? [200, order] : [404, { error: "There is no such order" }];
  },
};

async function sendEmail(order, to, requestId) {
  const res = await fetch(`${MAILER}/emails`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Request-ID": requestId },
    body: JSON.stringify({ to, orderId: order.orderId }),
  }).catch((error) => ({ ok: false, status: error.message }));
  order.status = res.ok ? "emailed" : "failed";
  if (res.ok) order.email = await res.json();
  console.log(`${requestId} ${order.orderId} is ${order.status}`);
}

http
  .createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const [, path, id] = req.url.split("/");
    const token = req.headers.authorization?.replace("Bearer ", "");
    const route = routes[`${req.method} /${path}`];
    const [status, body] = route
      ? route({
          id,
          body: text ? JSON.parse(text) : {},
          email: sessions.get(token),
          requestId: req.headers["x-request-id"] ?? newId("req"),
        })
      : [404, { error: "There is no such page" }];
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  })
  .listen(process.env.PORT ?? 4000, function () {
    console.log(`listening on http://localhost:${this.address().port}`);
  });
