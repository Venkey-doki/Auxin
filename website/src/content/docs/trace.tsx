import { A, B, Code, CodeFile, DocTable, H3, List, Note, P, Sample } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "trace",
  name: "See where a request went",
  title: "See where a request went",
  lede: "Send a request, and Auxin shows every service it reached, what each one did and how long it took.",
  intro: (
    <P>
      Open the request in its flow and look at the <B>Trace</B> tab of the response. How much is there depends on your services: those that send OpenTelemetry
      traces show each step, all others show what they logged.
    </P>
  ),
  sections: [
    {
      id: "journey",
      title: "The journey",
      body: (
        <>
          <P>With traces, the tab opens with one line for each thing the request did, under the step that led to it:</P>
          <Sample
            name="POST /orders, a sample"
            code={`
api-gateway      received POST /orders                          96ms
auth-service       received POST /sessions/check                11ms
orders-service     received POST /orders                        74ms
orders-service       stored cart:42 in redis                     2ms
orders-service       saved in postgres (INSERT orders)           6ms
orders-service       sent a message to "emails" (RabbitMQ)       3ms
                       waited 210 ms in "emails"
email-worker           picked up a message from "emails"       640ms
`}
          />
          <P>
            Click a line for its spans and for what that service logged meanwhile. A step that went wrong says <B>Failed</B> and why. Below the journey are all
            spans on one time axis, and then the log lines.
          </P>
          <P>
            On the flow's map, the services light up in the order the request reached them, with the databases, caches and queues it used. A label says where it
            is now, such as <Code>now at rabbitmq</Code>.
          </P>
          <P>
            To see one on your own machine, copy the example <A to="/examples/follow-a-job">Follow a job through Redis and a worker</A>.
          </P>
        </>
      ),
      find: "spans waterfall steps sql query redis distributed tracing",
    },
    {
      id: "listening",
      title: "When it is over",
      body: (
        <>
          <P>
            Work often goes on after the response. Auxin keeps listening until nothing new has come for 6 seconds and every message was picked up, but no longer
            than 2 minutes after the response. The next request doesn't wait for that.
          </P>
          <DocTable
            first="wide"
            head={["It says", "Meaning"]}
            rows={[
              ["Still running", "The request or one of its steps isn't done"],
              ["Still listening", "All steps so far are done, and more may come"],
              ["nobody seen picking it up yet", "A message was sent, and no service has reported reading it"],
              ["Finished in 1.20s", "The work is over, and this is how long all of it took"],
            ]}
          />
        </>
      ),
      find: "async background worker how long",
    },
    {
      id: "running",
      title: "See steps while they run",
      body: (
        <>
          <P>
            An OpenTelemetry SDK reports a step only once it has ended. For Node and Python services, turn on <B>Show steps while they run</B> in the service's
            settings, and a slow step shows from its start. The switch appears when the service's traces go to Auxin.
          </P>
          <P>
            Auxin then loads a small file of its own into the service, through <Code>NODE_OPTIONS</Code> and <Code>PYTHONPATH</Code>. Your code isn't changed.
            It isn't loaded if the start command sets one of these variables itself, or if the service runs in a container.
          </P>
          <Note>
            If a <Code>.env</Code> file of the service sets one of the two, Auxin leaves that variable alone and says so in the log. Set it under{" "}
            <B>Environment variables</B> in Auxin as well, and both work.
          </Note>
        </>
      ),
      find: "live in progress NODE_OPTIONS PYTHONPATH",
    },
    {
      id: "logs",
      title: "Without traces: from the logs",
      body: (
        <>
          <P>
            Every request a flow sends carries <Code>X-Request-ID</Code>, such as <Code>aux-7f3a91c2</Code>, and a <Code>traceparent</Code> header. Auxin looks
            for both in your services' logs, and for ids from the request and the response, such as an order number. The first service to log one comes first.
          </P>
          <P>
            Times from logs are marked with ≈, because a line says when it was printed, not when the work began. <B>Show nearby lines</B> adds what the flow's
            services logged at that time without an id.
          </P>
          <H3>Let a service log the id</H3>
          <P>One line in each service is enough, and one more passes the id on to the next. In Express:</P>
          <CodeFile
            name="api-gateway/server.js"
            code={`
app.use((req, res, next) => {
  console.log(req.method, req.path, req.headers["x-request-id"]);
  next();
});

app.post("/orders", async (req, res) => {
  const answer = await fetch("http://localhost:4020/orders", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-request-id": req.headers["x-request-id"] ?? "",
    },
    body: JSON.stringify(req.body),
  });
  res.status(answer.status).json(await answer.json());
});
`}
          />
          <P>In FastAPI:</P>
          <CodeFile
            name="orders-service/main.py"
            code={`
@app.middleware("http")
async def log_request(request, call_next):
    print(request.method, request.url.path, request.headers.get("x-request-id"))
    return await call_next(request)
`}
          />
        </>
      ),
      find: "correlation id x-request-id traceparent express fastapi logging middleware",
    },
    {
      id: "matches",
      title: "Which ids count",
      body: (
        <>
          <P>
            Under the lines, <B>Matched by</B> lists what Auxin found them by. Besides the two headers, these count from the URL, the JSON bodies and the values
            you extract:
          </P>
          <List
            items={[
              "UUIDs, numbers, and ids that mix letters and digits, from 6 characters on.",
              <>
                Fields called <Code>id</Code>, <Code>uuid</Code> or <Code>guid</Code>, or that end like <Code>orderId</Code> or <Code>order_id</Code>, from 4
                characters on.
              </>,
            ]}
          />
          <P>Secrets are never used to match.</P>
        </>
      ),
      find: "match correlation",
    },
    {
      id: "gaps",
      title: "Where the trail ends",
      body: (
        <>
          <P>
            If work went on but the trace didn't, a note under the last step says so. <B>How to show it</B> opens the lines that continue it, ready to copy.{" "}
            <A to="/docs/queues">Queues and workers</A> has them too.
          </P>
          <P>
            If there are no steps at all, look at <B>Services</B> under <B>Traces</B>: it says for each service whether its traces arrive.{" "}
            <A to="/docs/opentelemetry">OpenTelemetry</A> shows how to add them.
          </P>
        </>
      ),
      find: "missing spans broken trace incomplete",
    },
  ],
};
