import { A, B, Code, DocTable, List, P } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "limits",
  name: "Limits",
  title: "Limits",
  lede: "How much Auxin keeps, how long it waits, and what it can't do yet.",
  sections: [
    {
      id: "waits",
      title: "How long it waits",
      body: (
        <DocTable
          first="even"
          head={["For", "Time"]}
          rows={[
            [
              "A service to become ready, in a group with an order",
              <>
                60 seconds, unless its rule is <B>time is up</B>
              </>,
            ],
            ["A service to end after Stop", "5 seconds, then it is killed"],
            ["All services to end after you quit", "2.5 seconds, then they are killed"],
            [
              "The answer to a request",
              <>
                30 seconds. <Code>timeoutMs</Code> in the flow file changes it.
              </>,
            ],
            ["Work behind a request to go quiet", "6 seconds without anything new, and at most 2 minutes after the response"],
            [
              "Log lines after a response",
              <>
                1.5 seconds. <Code>graceMs</Code> in the flow file changes it.
              </>,
            ],
          ]}
        />
      ),
      find: "timeout seconds",
    },
    {
      id: "keeps",
      title: "How much it keeps",
      body: (
        <DocTable
          first="even"
          head={["Of", "It keeps"]}
          rows={[
            ["A service's log", "The last 10,000 lines"],
            ["Runs of a flow", "The last 30"],
            ["A body in a saved run", "The first 64 KB"],
            ["A journey in a saved run", "The first 500 steps"],
            ["A response on screen", "The first 10 MB. All of it is in a file you can open."],
            ["Spans", "The latest 50,000, or 64 MB"],
            ["A value in a span, such as a prompt", "The first 16 KB"],
            ["The list of traces", "The latest 100"],
          ]}
        />
      ),
      find: "maximum size truncated cut",
    },
    {
      id: "flows",
      title: "In flows",
      body: (
        <List
          items={[
            "HTTP only. No gRPC, WebSockets, message queues or databases as steps.",
            "HTTP/1.1. GraphQL works as a POST with a JSON body.",
            <>
              No file uploads as a multipart form (<Code>curl -F</Code>).
            </>,
            "No scripts before or after a request, and no load tests.",
            "At most 4 requests at once in a parallel block, 5 retries for a request, and 10 redirects.",
            "The same header can't be sent twice.",
          ]}
        />
      ),
      find: "grpc websocket graphql multipart unsupported",
    },
    {
      id: "traces",
      title: "In traces",
      body: (
        <List
          items={[
            "OTLP over HTTP, not over gRPC.",
            "One batch may have 8 MB. A larger one is refused whole.",
            "Services in containers aren't pointed at Auxin for you.",
            "A request is followed through up to 8 queues in a row and 200 traces.",
            "Metrics and logs in OpenTelemetry's format are ignored.",
          ]}
        />
      ),
      find: "4317 grpc batch size",
    },
    {
      id: "systems",
      title: "What differs between systems",
      body: (
        <>
          <DocTable
            head={["System", "What to know"]}
            rows={[
              [
                "Windows",
                <>
                  Auxin can't ask the system which ports a service listens on, so it goes by the port it was told to use and by its log. The map doesn't see
                  open connections. A curl you copy is for bash, such as Git Bash.
                </>,
              ],
              [
                "Linux",
                <>
                  Ports are found with <Code>lsof</Code>. The <Code>.deb</Code> and <Code>.rpm</Code> packages bring it along.
                </>,
              ],
              ["macOS", "Before macOS 14, the system may slow Auxin down while you can't see its window, and with it starts and flows."],
            ]}
          />
        </>
      ),
      find: "windows linux macos lsof platform support",
    },
    {
      id: "app",
      title: "The app itself",
      body: (
        <>
          <List
            items={[
              <>
                It has to be open. The <Code>auxin</Code> command can't start services or run flows without it, on a server or in CI.
              </>,
              "It doesn't update itself.",
              "It isn't signed by Apple or Microsoft yet, so a downloaded one has to be allowed once.",
              "Groups and start commands are saved on your machine and can't be shared as files.",
            ]}
          />
          <P>
            Something is missing? <A to="https://github.com/Venkey-doki/Auxin/issues">Say so on GitHub</A>.
          </P>
        </>
      ),
      find: "ci server headless updates signing roadmap",
    },
  ],
};
