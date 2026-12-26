import { A, B, Code, CodeFile, Commands, DocTable, Note, P, Terminal } from "@/components/doc";
import type { Example } from "./types";
import apiPackage from "./files/checkout/api.package.json?raw";
import api from "./files/checkout/api.server.js?raw";
import flow from "./files/checkout/checkout.flow.json?raw";
import ignore from "./files/checkout/gitignore.txt?raw";
import env from "./files/checkout/local.json?raw";
import secret from "./files/checkout/local.secret.json?raw";
import mailerPackage from "./files/checkout/mailer.package.json?raw";
import mailer from "./files/checkout/mailer.server.js?raw";

export const example: Example = {
  slug: "test-checkout",
  title: "Test checkout from order to email",
  sentence: "Log in, place an order, wait until its email is out, and check every answer. One flow does it again after each change.",
  uses: [
    { name: "Node API", color: "#7aa2f7" },
    { name: "mailer", color: "#9fd36c" },
    { name: "flow with a secret", color: "#c49bf2" },
  ],
  needs: "Node 18 or newer",
  lede: "A flow that logs in, uses the token it gets, places an order and waits until the email for it is out. Run it again after every change.",
  have: [
    "Two small services: an API with a login and orders, and a mailer that it calls in the background.",
    "A flow of three requests with checks, in a file you can commit.",
    "A password that stays out of git, and out of everything Auxin saves.",
  ],
  steps: [
    {
      id: "api",
      title: "The API",
      brings: ["api"],
      body: (
        <>
          <P>Neither service has anything to install. Make the folders:</P>
          <Commands lines={["mkdir -p checkout/api checkout/mailer", "cd checkout", "mkdir -p .auxin/flows .auxin/env"]} />
          <P>
            The API answers a login with a token, and an order with 202 before the email is out. It passes on the <Code>X-Request-ID</Code> that every request
            from Auxin has, and prints it. That is how the request is found again in both logs.
          </P>
          <CodeFile name="checkout/api/package.json" code={apiPackage} />
          <CodeFile name="checkout/api/server.js" code={api} />
        </>
      ),
    },
    {
      id: "mailer",
      title: "The mailer",
      brings: ["mailer"],
      body: (
        <>
          <P>It takes most of a second for each email, as a mail server would.</P>
          <CodeFile name="checkout/mailer/package.json" code={mailerPackage} />
          <CodeFile name="checkout/mailer/server.js" code={mailer} />
        </>
      ),
    },
    {
      id: "flow",
      title: "The flow",
      brings: ["flow"],
      body: (
        <>
          <P>
            You can build all of this in the app, request by request. Here it is as the file that the app would save: put it in <Code>.auxin/flows</Code>, and
            it shows up under <B>Flows</B>.
          </P>
          <CodeFile name="checkout/.auxin/flows/checkout.flow.json" code={flow} />
          <DocTable
            head={["Request", "What it does"]}
            rows={[
              [
                "Log in",
                <>
                  Sends the email and the password from the environment. <Code>extract</Code> keeps the token of the answer as <Code>{"{{accessToken}}"}</Code>.
                </>,
              ],
              [
                "Place an order",
                <>
                  Sends that token along, checks for a 202 with two items, and keeps the <Code>{"{{orderId}}"}</Code>.
                </>,
              ],
              [
                "Wait for the email",
                <>
                  Asks for the order every half second until its status is <Code>emailed</Code>, at most 20 times. Then it checks who got the email.
                </>,
              ],
            ]}
          />
        </>
      ),
    },
    {
      id: "environment",
      title: "The environment and its secret",
      body: (
        <>
          <P>
            What may be shared goes into <Code>local.json</Code>, and what may not into <Code>local.secret.json</Code> next to it. A flow uses both in the same
            way.
          </P>
          <CodeFile name="checkout/.auxin/env/local.json" code={env} />
          <CodeFile name="checkout/.auxin/env/local.secret.json" code={secret} />
          <P>
            If you type a secret in the app, Auxin adds these lines to <Code>.gitignore</Code> for you. You have just written the file by hand, so add them
            yourself, before you commit:
          </P>
          <CodeFile name="checkout/.gitignore" code={ignore} />
          <P>
            <Code>{"{{api}}"}</Code> needs no entry. It is the address of the service called <Code>api</Code>, on the port that Auxin saw it open. For another
            machine, add an environment with a URL of its own: see <A to="/docs/environments">Environments and secrets</A>.
          </P>
        </>
      ),
    },
    {
      id: "run",
      title: "Run it",
      body: (
        <>
          <P>
            Open the <Code>checkout</Code> folder in Auxin and start <Code>mailer</Code> and <Code>api</Code> in the sidebar. Then open <B>Checkout</B> under{" "}
            <B>Flows</B> and press <B>Run flow</B>. From a terminal it looks like this:
          </P>
          <Terminal
            command="auxin flow run Checkout"
            prints={`
✓ Log in  200  12 ms
✓ Place an order  202  16 ms
✓ Wait for the email  200  1 ms

Checkout passed.
`}
          />
          <P>
            Now open <B>Place an order</B> and look at its <B>Trace</B> tab. The services have no tracing of any kind, and still you see where the order went:
            first <Code>api</Code>, then <Code>mailer</Code>, with the log lines that carry this request's id.
          </P>
          <CodeFile
            name="Trace"
            copy={false}
            code={`
api     aux-d292a355 received ord_2344813a06d5
mailer  aux-d292a355 sent "Your order ord_2344813a06d5"
api     aux-d292a355 ord_2344813a06d5 is emailed
`}
          />
          <P>
            The run is saved in <B>Run history</B>. The password, the token and the <Code>Authorization</Code> header are dots there.
          </P>
        </>
      ),
    },
    {
      id: "break",
      title: "See it fail",
      body: (
        <>
          <P>
            A test you have never seen fail proves little. Stop <Code>mailer</Code> and run the flow again. The order is still accepted, so the first two
            requests pass. After ten seconds the third gives up:
          </P>
          <CodeFile
            name="auxin flow run Checkout"
            copy={false}
            code={`
✓ Log in  200  1 ms
✓ Place an order  202  1 ms
✗ Wait for the email  200  3 ms
    poll until body.status == "emailed"
    body.email.to == "ann@example.com"
    body.email.subject contains "Your order"

Checkout failed.
`}
          />
          <Note title="Your own API">
            Start from a curl command: paste it into a flow, and Auxin turns the address into the service's name and moves the token to your secrets. The{" "}
            <A to="/docs/flows">docs on flows</A> show the rest.
          </Note>
        </>
      ),
    },
  ],
  places: [
    { id: "flow", name: "Checkout", about: "the flow in Auxin", kind: "service", color: "#c49bf2", at: [28, 16], label: "above" },
    { id: "api", name: "api", about: "Node, port 4000", kind: "service", color: "#7aa2f7", at: [66, 42], label: "right" },
    { id: "mailer", name: "mailer", about: "Node, port 4100", kind: "service", color: "#9fd36c", at: [30, 78], label: "below" },
  ],
  way: [
    { to: "flow" },
    [46, 20],
    {
      to: "api",
      prints: [
        { who: "Log in", did: "200", ms: 12 },
        { who: "Place an order", did: "202", ms: 16 },
      ],
    },
    [52, 66],
    { to: "mailer", waits: { ms: 900, print: { who: "mailer", did: "sent “Your order ord_2344813a06d5”" } } },
    [38, 54],
    { to: "api" },
    [44, 32],
    { to: "flow", prints: [{ who: "Wait for the email", did: "200", ms: 1 }] },
  ],
  send: "Watch the flow run",
};
