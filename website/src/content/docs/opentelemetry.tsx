import { A, B, Code, CodeFile, Commands, DocTable, H3, List, Note, P } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "opentelemetry",
  name: "OpenTelemetry",
  title: "Send OpenTelemetry traces to Auxin",
  lede: "Auxin has a trace receiver built in and points your services at it. If one has no OpenTelemetry yet, here is what to add.",
  sections: [
    {
      id: "check",
      title: "See whether you're done already",
      body: (
        <P>
          Open <B>Traces</B> in the sidebar and choose <B>Services</B>. A service that says <B>Receiving traces</B> needs nothing.{" "}
          <B>Set up, nothing received yet</B> means: start it from Auxin and use it. If it says <B>No OpenTelemetry found</B>, go on with the part for its
          language.
        </P>
      ),
    },
    {
      id: "node",
      title: "Node",
      body: (
        <>
          <P>This needs no change to your code for most libraries. Install three packages in the service:</P>
          <Commands
            lines={["npm install @opentelemetry/api @opentelemetry/instrumentation \\", "  @opentelemetry/auto-instrumentations-node"]}
            label="Copy command"
          />
          <P>
            In the service's settings in Auxin, add this under <B>Environment variables</B>, and turn on <B>Send OpenTelemetry traces to Auxin</B>:
          </P>
          <CodeFile name="NODE_OPTIONS" code="--require @opentelemetry/auto-instrumentations-node/register" />
          <H3>ES modules</H3>
          <P>
            If <Code>package.json</Code> says <Code>"type": "module"</Code>, or the files end in <Code>.mjs</Code>, OpenTelemetry also needs its loader:
          </P>
          <CodeFile
            name="NODE_OPTIONS"
            code="--require @opentelemetry/auto-instrumentations-node/register --experimental-loader=@opentelemetry/instrumentation/hook.mjs"
          />
          <P>
            Without it, most of what the service does is missing. Leave it out for CommonJS services: started with <Code>tsx</Code>, they would lose the spans
            of their libraries.
          </P>
          <H3>So that Stop is quick</H3>
          <P>
            The <Code>register</Code> file catches the signal that ends a program, and then doesn't end it. If your code doesn't exit on SIGTERM itself, Stop
            takes 5 seconds, until Auxin kills the service. One line changes that and leaves time for the last spans:
          </P>
          <CodeFile name="server.js" code={`process.once("SIGTERM", () => setTimeout(process.exit, 1000));`} />
        </>
      ),
      find: "javascript typescript express nestjs next.js nextjs fastify esm mjs instrumentation",
    },
    {
      id: "python",
      title: "Python",
      body: (
        <>
          <P>In the service's virtualenv:</P>
          <Commands lines={["pip install opentelemetry-distro opentelemetry-exporter-otlp-proto-http", "opentelemetry-bootstrap -a install"]} />
          <P>
            The second command looks at what you have installed and adds the instrumentation for it. Then, in the service's settings in Auxin, put{" "}
            <Code>opentelemetry-instrument</Code> before the start command:
          </P>
          <CodeFile name="Start command" code="opentelemetry-instrument uvicorn main:app --port 4020" />
          <P>
            Add this variable, or the log loses lines from Flask and Celery, and turn on <B>Send OpenTelemetry traces to Auxin</B>:
          </P>
          <CodeFile name="Environment variable" code="OTEL_PYTHON_DISABLED_INSTRUMENTATIONS=logging" />
          <Note>
            With <Code>uvicorn --reload</Code>, versions of <Code>opentelemetry-instrumentation</Code> before 0.63 send no spans at all. Update it, or leave out{" "}
            <Code>--reload</Code>.
          </Note>
        </>
      ),
      find: "fastapi flask django uvicorn gunicorn celery pip opentelemetry-instrument",
    },
    {
      id: "others",
      title: "Go, Java, .NET and others",
      body: (
        <>
          <P>
            Any SDK that can send OTLP over HTTP works. Those below read the variables Auxin sets, so your code needs no address. We tried Auxin with Node and
            Python; for the others, follow the language's own guide.
          </P>
          <DocTable
            head={["Language", "What to add"]}
            rows={[
              [
                "Go",
                <>
                  The SDK with the exporter <Code>otlptracehttp</Code>, and the instrumentation for your router. Not <Code>otlptracegrpc</Code>.
                </>,
              ],
              [
                "Java",
                <>
                  The Java agent: <Code>JAVA_TOOL_OPTIONS=-javaagent:/path/to/opentelemetry-javaagent.jar</Code>
                </>,
              ],
              [
                ".NET",
                <>
                  <Code>OpenTelemetry.Extensions.Hosting</Code>, <Code>OpenTelemetry.Instrumentation.AspNetCore</Code> and{" "}
                  <Code>OpenTelemetry.Exporter.OpenTelemetryProtocol</Code>
                </>,
              ],
              [
                "Others",
                <>
                  See <A to="https://opentelemetry.io/docs/languages/">opentelemetry.io</A>
                </>,
              ],
            ]}
          />
        </>
      ),
      find: "golang kotlin spring boot csharp dotnet ruby php rust java agent",
    },
    {
      id: "sets",
      title: "What Auxin sets itself",
      body: (
        <>
          <P>
            With <B>Send OpenTelemetry traces to Auxin</B> on, a service is started with these variables. One you set yourself in its settings stays as you set
            it.
          </P>
          <DocTable
            first="even"
            head={["Variable", "Value"]}
            rows={[
              [<Code>OTEL_EXPORTER_OTLP_ENDPOINT</Code>, <Code>http://127.0.0.1:4318</Code>],
              [<Code>OTEL_EXPORTER_OTLP_PROTOCOL</Code>, <Code>http/protobuf</Code>],
              [
                <Code>OTEL_SERVICE_NAME</Code>,
                <>
                  The service's name in Auxin, or the one in its <Code>.env</Code>
                </>,
              ],
              [
                <Code>OTEL_BSP_SCHEDULE_DELAY</Code>,
                <>
                  <Code>200</Code>, or the one in its <Code>.env</Code>. SDKs otherwise hold spans for up to 5 seconds.
                </>,
              ],
              [
                <Code>NO_PROXY</Code>,
                <>
                  <Code>127.0.0.1</Code> is added, but only if the service uses <Code>HTTP_PROXY</Code>. Its traces would go to the proxy otherwise.
                </>,
              ],
            ]}
          />
          <H3>When the switch is on by itself</H3>
          <P>
            If the service's own files name an OpenTelemetry package: <Code>package.json</Code>, <Code>requirements.txt</Code>, <Code>pyproject.toml</Code>,{" "}
            <Code>go.mod</Code>, <Code>pom.xml</Code>, <Code>build.gradle</Code> or a <Code>.csproj</Code>. It stays off if the service's <Code>.env</Code>{" "}
            already sends traces somewhere else, so nothing you have set up breaks. Turning it on overrides that.
          </P>
          <P>
            Packages you only installed with <Code>pip install</Code> aren't seen. Turn the switch on yourself then.
          </P>
        </>
      ),
      find: "OTEL_ environment variables endpoint protocol service name",
    },
    {
      id: "receiver",
      title: "The receiver",
      body: (
        <>
          <List
            items={[
              <>
                It listens on <Code>127.0.0.1:4318</Code>, so only programs on your machine reach it.
              </>,
              <>
                If another program has that port, such as Jaeger or a collector of yours, it takes <Code>4319</Code>. Services Auxin starts are told so.
              </>,
              <>
                It takes traces as OTLP over HTTP, as protobuf or JSON. gRPC (port 4317) isn't supported. Metrics and logs are accepted and thrown away, so
                exporters don't complain.
              </>,
              "Spans stay in memory and are gone when you quit. What looks like a password or a token in them is masked.",
            ]}
          />
        </>
      ),
      find: "jaeger collector zipkin grpc 4317 4318 4319 otlp port",
    },
    {
      id: "elsewhere",
      title: "Services Auxin doesn't start",
      body: (
        <>
          <P>
            In your own terminal, put <Code>auxin run --</Code> before the command. It then gets the same variables:
          </P>
          <Commands lines={["auxin run -- npm run dev"]} label="Copy command" />
          <P>
            Variables from the service's settings in Auxin, such as <Code>NODE_OPTIONS</Code>, aren't passed on there. Set them in that terminal.
          </P>
          <P>Services in containers aren't set up for you, and their traces are missing unless you point them at the receiver yourself.</P>
        </>
      ),
      find: "docker container own terminal auxin run",
    },
  ],
};
