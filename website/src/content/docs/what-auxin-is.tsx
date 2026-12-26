import { A, Code, DocTable, List, P, Sample } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "what-auxin-is",
  name: "What Auxin is",
  title: "What Auxin is",
  lede: "Auxin runs the services you work on from one window, and shows you where a request went in them.",
  intro: (
    <>
      <P>
        You point it at the folder that holds your repos. It finds the services in there, starts them with one click or in an order you choose, and shows their
        logs together. Send a request, and it tells you which services that request reached, what each of them did and how long it took, also behind a queue.
      </P>
      <P>
        It is a desktop app for macOS, Windows and Linux, and a command for your terminal. It is made for your own machine: the five or ten services that have
        to run while you work on one of them.
      </P>
    </>
  ),
  sections: [
    {
      id: "parts",
      title: "What you can do with it",
      body: (
        <DocTable
          head={["Part", "What you get", "Read on"]}
          rows={[
            ["Run", "Every service with its state, its port and its log. Start one, or a group in order.", <A to="/docs/start-services">Start services</A>],
            ["Test", "Flows: HTTP requests in a row, with checks, that you can run again after each change.", <A to="/docs/flows">Flows</A>],
            ["Follow", "The way of one request through your services, databases, queues and workers.", <A to="/docs/trace">See where a request went</A>],
            ["Map", "Which service calls which, and what they store things in.", <A to="/docs/map">The map</A>],
          ]}
        />
      ),
    },
    {
      id: "needs",
      title: "What your services need",
      body: (
        <>
          <P>Nothing new. Anything you can start with a command works, in any language. What you see of a request depends on what a service tells:</P>
          <DocTable
            head={["If a service", "Auxin shows"]}
            rows={[
              ["Runs", "Its state, its port and its log"],
              [
                "Logs request ids",
                "Also that a request reached it, with the matching log lines and approximate times. An id from the request or the response, such as an order number, is enough.",
              ],
              [
                "Sends traces",
                <>
                  Also each step it took: queries, cache reads, messages, calls to models, with measured times. This takes an{" "}
                  <A to="/docs/opentelemetry">OpenTelemetry</A> SDK.
                </>,
              ],
            ]}
          />
        </>
      ),
    },
    {
      id: "words",
      title: "Words you'll meet",
      body: (
        <DocTable
          head={["Word", "Meaning"]}
          rows={[
            ["Workspace", "The folder you open. Its subfolders are your repos."],
            ["Service", "Something Auxin can start: a repo, or one app of a monorepo."],
            ["Group", "Services you start and watch together."],
            ["Flow", "A list of HTTP requests that run in order."],
            ["Environment", "Values and addresses a flow uses, such as local or staging."],
            ["Trace", "What services report about one request, in OpenTelemetry's format."],
            ["Journey", "A trace in plain words, one line per step."],
          ]}
        />
      ),
      find: "glossary terms",
    },
    {
      id: "sample",
      title: "The sample in these pages",
      body: (
        <>
          <P>Commands, files and outputs in the docs use a made-up workspace called shop. The times in them are examples, not measurements.</P>
          <Sample
            name="~/code/shop"
            code={`
api-gateway/       Node, listens on 4000
auth-service/      Node, listens on 4010
orders-service/    Python, listens on 4020
email-worker/      Python, reads a queue
infra/             compose.yaml with Postgres, Redis and RabbitMQ
`}
          />
        </>
      ),
    },
    {
      id: "not-yet",
      title: "What it doesn't do",
      body: (
        <>
          <List
            items={[
              "Flows send HTTP requests only. There are no steps for gRPC, queues or databases.",
              <>
                The app has to be open. The <Code>auxin</Code> command asks it to do the work, so neither works on a server or in CI.
              </>,
              "Traces are received over HTTP, not over gRPC.",
              "It isn't a debugger or an editor. It opens a service's folder in VS Code for you.",
            ]}
          />
          <P>
            All numbers and gaps are listed under <A to="/docs/limits">Limits</A>.
          </P>
        </>
      ),
    },
    {
      id: "next",
      title: "Where to start",
      body: (
        <P>
          <A to="/docs/install">Install Auxin</A>, then <A to="/docs/workspace">open your workspace</A>. If you would rather begin with something to copy, look
          at the <A to="/examples">examples</A>.
        </P>
      ),
    },
  ],
};
