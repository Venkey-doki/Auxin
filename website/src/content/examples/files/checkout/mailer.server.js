const http = require("node:http");

http
  .createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const { to, orderId } = JSON.parse(text);
    const email = { to, subject: `Your order ${orderId}` };
    // A real one would talk to a mail server here.
    setTimeout(() => {
      console.log(`${req.headers["x-request-id"]} sent "${email.subject}"`);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(email));
    }, 900);
  })
  .listen(process.env.PORT ?? 4100, function () {
    console.log(`listening on http://localhost:${this.address().port}`);
  });
