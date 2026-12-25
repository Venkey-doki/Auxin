import { A, B, Code, CodeFile, DocTable, H3, List, Note, P } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "checks",
  name: "Checks and retries",
  title: "Checks, polling and retries",
  lede: "Say what a good answer looks like, wait for work that finishes later, and try again when a service isn't up to it yet.",
  sections: [
    {
      id: "checks",
      title: "Check a response",
      body: (
        <>
          <P>
            Without checks, a request passes if its status is below 400. Add your own in the <B>Checks</B> tab: what to look at, how to compare, and with what.
          </P>
          <DocTable
            first="wide"
            head={["Check", "Passes if"]}
            rows={[
              [<Code>status == 201</Code>, "The status is 201"],
              [<Code>time {"<"} 500</Code>, "The answer took less than 500 ms"],
              [<Code>body.items length == 3</Code>, "The list has three entries"],
              [<Code>header.content-type contains json</Code>, "The header has that text in it"],
              [<Code>body.error !exists</Code>, "There is no such field, or it is null"],
            ]}
          />
          <P>
            If one of them fails, the request fails and the flow stops there. The response says what came instead: <Code>status == 201 · got 500</Code>. Your
            own checks take the place of the one below 400, so keep a check on the status.
          </P>
        </>
      ),
      find: "assert assertion expect status code test",
    },
    {
      id: "paths",
      title: "What you can look at",
      body: (
        <>
          <P>The same paths work in checks, in conditions, in polling and to extract values.</P>
          <DocTable
            first="wide"
            head={["Path", "Gives"]}
            rows={[
              [<Code>status</Code>, "The status code"],
              [<Code>time</Code>, "The response time in milliseconds"],
              [<Code>header.location</Code>, "A header, whatever its case"],
              [<Code>body</Code>, "The whole body"],
              [<Code>body.user.id</Code>, "A field in a JSON body"],
              [<Code>body.items[0].sku</Code>, "An entry of a list. The first is 0, the last is -1."],
              [<Code>body.items[*].sku</Code>, "The first entry that has this field"],
              [<Code>{'body["order.id"]'}</Code>, "A field with a dot in its name"],
            ]}
          />
        </>
      ),
      find: "jsonpath json path extract",
    },
    {
      id: "operators",
      title: "How it compares",
      body: (
        <>
          <DocTable
            head={["Operator", "Passes if"]}
            rows={[
              [
                <>
                  <Code>==</Code> <Code>!=</Code>
                </>,
                <>Both are the same, or not. The number 200 and the text "200" count as the same.</>,
              ],
              [
                <>
                  <Code>{"<"}</Code> <Code>{"<="}</Code> <Code>{">"}</Code> <Code>{">="}</Code>
                </>,
                "Both are numbers and compare that way",
              ],
              [<Code>contains</Code>, "A text has this in it, a list has this entry, or an object has this field"],
              [<Code>matches</Code>, "A regular expression fits"],
              [
                <>
                  <Code>exists</Code> <Code>!exists</Code>
                </>,
                "The value is there and isn't null, or the opposite",
              ],
              [<Code>length ==</Code>, "A text, a list or an object has this many characters, entries or fields"],
            ]}
          />
          <P>
            Write the expected value as JSON: <Code>200</Code>, <Code>true</Code>, <Code>"done"</Code>. A single word works without quotes.
          </P>
        </>
      ),
      find: "regex equals greater less",
    },
    {
      id: "poll",
      title: "Wait for work that finishes later",
      body: (
        <>
          <P>
            In the <B>Poll</B> tab, tick <B>Repeat this request until a condition holds</B>. Auxin sends it again every second, at most 30 times, unless you set
            other numbers. Checks and extracted values then use the last response. If the condition never holds, the request fails.
          </P>
          <CodeFile
            name="A request that polls"
            code={`
{
  "id": "invoice",
  "type": "http",
  "name": "Wait for the invoice",
  "http": { "method": "GET", "url": "{{api-gateway}}/orders/{{orderId}}" },
  "wait": {
    "until": [{ "left": "body.invoice.state", "op": "==", "right": "sent" }],
    "everyMs": 1000,
    "maxTries": 30
  },
  "extract": { "invoiceId": "body.invoice.id" }
}
`}
          />
          <P>
            The example <A to="/examples/test-checkout">Test checkout from order to email</A> has a whole flow that waits like this, and the services for it.
          </P>
        </>
      ),
      find: "polling until eventually async job wait",
    },
    {
      id: "retry",
      title: "Try again",
      body: (
        <>
          <P>
            In the <B>Retry</B> tab, tick <B>Send it again if it fails</B>. It then goes out up to two more times, or up to five if you say so. The first pause
            is half a second, unless you set another, and each one after it is twice as long, up to about 30 seconds. All vary a little, so that several
            requests don't hit a service together.
          </P>
          <DocTable
            first="wide"
            head={["Retry", "Covers"]}
            rows={[
              ["on errors and 5xx", "No answer at all, such as a refused connection or a timeout, and status 500 and up"],
              ["on any failure", "Also failed checks, and a poll that never matched"],
            ]}
          />
          <Note title="Careful with POST">A request that is sent again can do its work twice, such as creating a second order.</Note>
          <H3>In the file</H3>
          <CodeFile
            name="A request that tries again"
            code={`
{
  "id": "health",
  "type": "http",
  "name": "Is the gateway up",
  "http": { "method": "GET", "url": "{{api-gateway}}/health" },
  "retry": { "max": 5, "backoffMs": 500, "on": "errors" }
}
`}
          />
        </>
      ),
      find: "backoff exponential 5xx refused resend",
    },
    {
      id: "failure",
      title: "After a failure",
      body: (
        <>
          <P>Below the retry settings, choose what the flow does if the request still fails. Either way, the run counts as failed.</P>
          <List
            items={[
              <>
                <B>Stop the flow</B> skips everything after it. This is what happens if you choose nothing.
              </>,
              <>
                <B>Keep going</B> is for cleaning up, or for a step that may fail. In the file: <Code>"onFailure": "continue"</Code>.
              </>,
            ]}
          />
          <P>
            To see why a request failed inside a service, open its <A to="/docs/trace">Trace</A> tab.
          </P>
        </>
      ),
      find: "onFailure cleanup continue skip",
    },
  ],
};
