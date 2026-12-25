import { A, B, Code, CodeFile, Commands, DocTable, H3, Keys, List, Note, P, Steps } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "flows",
  name: "Flows",
  title: "Test requests with a flow",
  lede: "A flow is a list of HTTP requests that run in order against your services. Write it once, and run it again after every change.",
  sections: [
    {
      id: "first",
      title: "Your first flow",
      body: (
        <>
          <Steps
            items={[
              {
                title: (
                  <>
                    Press the plus beside <B>Flows</B>
                  </>
                ),
                body: <P>A new flow opens and asks for its first request. Click its name to change it.</P>,
              },
              {
                title: "Paste a curl command",
                body: (
                  <P>
                    From your terminal, from API docs, or from a browser's <B>Copy as cURL</B>. Or choose <B>Blank request</B> and fill it in.
                  </P>
                ),
              },
              {
                title: "Send it",
                body: (
                  <P>
                    <B>Send</B> (<Keys>⌘↵</Keys>) sends the open request. Its answer stands on the right, with where the request went in the <B>Trace</B> tab.
                  </P>
                ),
              },
              {
                title: "Add the next one and run them all",
                body: (
                  <P>
                    <B>Run flow</B> (<Keys>⌘⇧↵</Keys>) sends all requests in order and stops at the first that fails.
                  </P>
                ),
              },
            ]}
          />
          <P>
            No services at hand? <A to="/examples/test-checkout">Test checkout from order to email</A> has two small ones to copy, and a flow for them.
          </P>
        </>
      ),
      find: "create new flow http client postman insomnia api test",
    },
    {
      id: "curl",
      title: "Paste a curl",
      body: (
        <>
          <Commands
            lines={[
              "curl -X POST http://localhost:4000/orders \\",
              "  -H 'Authorization: Bearer eyJhbGciOi' \\",
              "  -H 'Content-Type: application/json' \\",
              '  -d \'{"sku":"A-100","quantity":2}\'',
            ]}
            label="Copy command"
          />
          <P>Auxin makes this portable before it saves it:</P>
          <List
            items={[
              <>
                <Code>localhost:4000</Code> is the port of api-gateway, so the URL becomes <Code>{"{{api-gateway}}/orders"}</Code>.
              </>,
              <>
                The token goes into your secrets, and the header says <Code>{"Bearer {{token}}"}</Code>. The same goes for cookies and API keys in headers.
              </>,
              "Other values that look like secrets stay in the request. The preview names them, so you can move them yourself.",
            ]}
          />
          <P>
            Files aren't read: for <Code>-d @order.json</Code>, choose the file in the <B>Body</B> tab afterwards. File uploads with <Code>-F</Code> aren't
            supported.
          </P>
          <P>
            The other way round, the <B>curl</B> tab of a request has <B>Copy as curl</B>. Secrets go in only with <B>Copy with secrets</B>.
          </P>
        </>
      ),
      find: "import export copy as curl browser devtools",
    },
    {
      id: "values",
      title: "Use a value in the next request",
      body: (
        <>
          <P>
            In the <B>Extract</B> tab, give a name on the left and a path into the response on the right. Later requests use it as <Code>{"{{orderId}}"}</Code>.
          </P>
          <DocTable
            head={["Name", "Path", "Takes"]}
            rows={[
              [<Code>orderId</Code>, <Code>body.id</Code>, "A field of the JSON body"],
              [<Code>firstSku</Code>, <Code>body.items[0].sku</Code>, "A field of the first item"],
              [<Code>location</Code>, <Code>header.location</Code>, "A header"],
            ]}
          />
          <P>
            If the path isn't there, the request fails, so the next one never runs with an empty value. All paths are under{" "}
            <A to="/docs/checks#paths">Checks, polling and retries</A>.
          </P>
        </>
      ),
      find: "extract chain pass value token login variable",
    },
    {
      id: "body",
      title: "Bodies, headers and time limits",
      body: (
        <>
          <DocTable
            head={["Body", "Sent as"]}
            rows={[
              ["JSON", <Code>application/json</Code>],
              ["Text", "As you typed it"],
              ["Form", <Code>application/x-www-form-urlencoded</Code>],
              ["File", "A file from the workspace, as it is. Variables in it aren't replaced."],
            ]}
          />
          <P>
            A header of your own wins over the one in this table. For your safety, a flow can't send files from outside the workspace, nor <Code>.env</Code>{" "}
            files, secrets or what is in <Code>.git</Code>.
          </P>
          <P>
            A request may take 30 seconds and follows up to 10 redirects. Requests of one run share their cookies. To allow more time, set{" "}
            <Code>timeoutMs</Code> in the flow file.
          </P>
        </>
      ),
      find: "upload payload content-type timeout cookies redirect multipart",
    },
    {
      id: "blocks",
      title: "Branch, or send several at once",
      body: (
        <>
          <P>
            <B>If block</B> looks at the response just before it and runs one of two lanes: <B>Then</B> if every condition holds, <B>Else</B> if not. Create a
            customer only if it isn't there yet, for example.
          </P>
          <P>
            <B>Parallel block</B> sends its requests at the same time, up to four in flight. All of them are sent, also if one fails. They can't use each
            other's values.
          </P>
          <P>Blocks hold requests, not other blocks.</P>
        </>
      ),
      find: "condition if else concurrent parallel",
    },
    {
      id: "before",
      title: "Checked before it runs",
      body: (
        <P>
          A flow with a mistake in it sends nothing. A strip above the requests says what is wrong: no URL, a variable without a value, a value that comes from
          a later request, or a service whose port isn't known yet. Click a line to go to its request.
        </P>
      ),
    },
    {
      id: "services",
      title: "The services of a flow",
      body: (
        <P>
          Above the requests is a small map. Add the services your requests go through with <B>Services</B> on it, and they light up as a request passes. Auxin
          looks for a request in the logs of all services it started, added or not; only <B>Show nearby lines</B> keeps to the ones you added. The links come
          from <A to="/docs/map">the project's map</A>.
        </P>
      ),
      find: "canvas map nodes",
    },
    {
      id: "history",
      title: "Compare runs",
      body: (
        <>
          <P>
            <B>Run history</B> in the top bar has the last 30 runs of a flow. Each is compared with the run before it: what got slower, and what passed then and
            fails now.
          </P>
          <List
            items={[
              <>
                <B>Trends</B> shows for each request its times over those runs, the median (p50), the 95th percentile (p95) and how often it failed.
              </>,
              <>
                <B>Replay</B> sends the requests of an old run again, as they were then, with today's environment.
              </>,
            ]}
          />
          <P>
            Tokens, passwords and your secrets are hidden in what is saved. <A to="/docs/files#hidden">Files and privacy</A> has the details.
          </P>
        </>
      ),
      find: "history replay p50 p95 regression slower",
    },
    {
      id: "file",
      title: "The flow file",
      body: (
        <>
          <P>
            Each flow is one JSON file in the workspace, made to be reviewed and committed. Auxin notices when it changes on disk, after a <Code>git pull</Code>{" "}
            or when you edit it yourself.
          </P>
          <CodeFile
            name=".auxin/flows/checkout.flow.json"
            code={`
{
  "$schema": "../schema/flow-2.json",
  "version": 2,
  "name": "Checkout",
  "services": [
    { "ref": "api-gateway", "alias": "api-gateway" },
    { "ref": "orders-service", "alias": "orders-service" }
  ],
  "steps": [
    {
      "id": "order",
      "type": "http",
      "name": "Place the order",
      "http": {
        "method": "POST",
        "url": "{{api-gateway}}/orders",
        "headers": { "Authorization": "Bearer {{token}}" },
        "body": { "json": { "sku": "A-100", "quantity": 2 } }
      },
      "extract": { "orderId": "body.id" },
      "checks": [{ "left": "status", "op": "==", "right": 201 }]
    },
    {
      "id": "read",
      "type": "http",
      "name": "Read it back",
      "http": { "method": "GET", "url": "{{api-gateway}}/orders/{{orderId}}" },
      "checks": [{ "left": "body.sku", "op": "==", "right": "A-100" }]
    }
  ]
}
`}
          />
          <P>
            <Code>ref</Code> is a service's folder in the workspace. <Code>$schema</Code> points to a file Auxin writes next to it, so VS Code and other editors
            complete and check the file without the internet.
          </P>
          <H3>Set only in the file</H3>
          <DocTable
            first="wide"
            head={["Field", "Without it", "What it does"]}
            rows={[
              [<Code>http.timeoutMs</Code>, "30000", "How long a request may take"],
              [<Code>trace.graceMs</Code>, "1500", "How long to wait after a response for log lines that belong to it"],
              [
                <Code>trace.injectHeaders</Code>,
                <Code>true</Code>,
                <>
                  Whether requests get <Code>X-Request-ID</Code> and <Code>traceparent</Code>. Turn it off only for a service that refuses headers it doesn't
                  know.
                </>,
              ],
            ]}
          />
          <Note title="No comments">
            JSON has none, so Auxin can't read a flow file with comments in it. Fields it doesn't know are fine: they stay when Auxin saves the file.
          </Note>
        </>
      ),
      find: "json schema format git commit share vs code autocomplete flow.json",
    },
  ],
};
