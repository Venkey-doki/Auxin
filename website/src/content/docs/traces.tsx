import { A, B, Code, Commands, DocTable, Keys, List, P } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "traces",
  name: "Traces",
  title: "Every trace, whoever started it",
  lede: "The Traces screen lists what your services did lately, whether a click in your own frontend, a scheduled job or a script set it off.",
  sections: [
    {
      id: "recent",
      title: "The latest traces",
      body: (
        <>
          <P>
            <B>Traces</B> in the sidebar shows the 100 traces that came in last, newest first. Each line has the time, what was asked for, the service that was
            asked, the number of spans and how long everything took. A trace with a failure in it says <B>Has errors</B>.
          </P>
          <P>
            Click one for its <A to="/docs/trace#journey">journey</A> and all its spans. <Keys>Esc</Keys> closes it. Work that a worker did for a request is
            part of that request's line, not a line of its own.
          </P>
          <P>The line you point at stays where it is while new ones come in. The top of the list counts them.</P>
        </>
      ),
      find: "recent list spans cron scheduled job frontend",
    },
    {
      id: "services",
      title: "Which services send traces",
      body: (
        <>
          <P>
            The tab <B>Services</B> has a line for each service. The same line is in the service's settings.
          </P>
          <DocTable
            first="wide"
            head={["It says", "What to do"]}
            rows={[
              ["Receiving traces", "Nothing. Beside it stands when the last ones came."],
              ["Set up, nothing received yet", "Start the service from Auxin, then use it."],
              [
                "Sends traces somewhere else",
                <>
                  Its <Code>.env</Code> names another address, or it uses its own Langfuse. To see them here, turn on the switch in its settings.
                </>,
              ],
              ["Turned off in Auxin", "Turn on the switch in its settings."],
              [
                "No OpenTelemetry found",
                <>
                  Add it: <A to="/docs/opentelemetry">OpenTelemetry</A>. If the service has an SDK that Auxin didn't notice, turn on the switch.
                </>,
              ],
            ]}
          />
        </>
      ),
      find: "no traces nothing received status health",
    },
    {
      id: "names",
      title: "A name Auxin doesn't know",
      body: (
        <P>
          Below the services, Auxin lists names that came with traces but belong to no service here. Usually the code sets a name of its own. Give the service
          this name under <B>Display name</B>, or write <Code>OTEL_SERVICE_NAME</Code> with it into the service's <Code>.env</Code> and press{" "}
          <B>Rescan folder</B>. Setting that variable in Auxin isn't enough: the match goes by the <Code>.env</Code> file and the display name.
        </P>
      ),
      find: "service.name unknown_service OTEL_SERVICE_NAME",
    },
    {
      id: "send",
      title: "Send traces from anything else",
      body: (
        <>
          <P>Every program on your machine that sends OTLP over HTTP can send here, a test run or a script for example. The easiest way:</P>
          <Commands lines={["auxin run -- node scripts/import.js"]} label="Copy command" />
          <P>Or set the variables yourself:</P>
          <Commands lines={["export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318", "export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf"]} />
          <P>
            If another program has port 4318, such as Jaeger, Auxin takes 4319. The address to use stands at the end of the tab <B>Services</B>.
          </P>
          <P>
            Code that runs in a web page can't: Auxin refuses what comes from a browser, so that no website can write to it. The requests your page sends to
            your services show up all the same.
          </P>
        </>
      ),
      find: "browser cors frontend script test otlp http",
    },
    {
      id: "kept",
      title: "What is kept",
      body: <List items={["The latest 50,000 spans, or 64 MB of them. The oldest trace goes first.", "In memory only. Quit Auxin and they are gone."]} />,
    },
  ],
};
