import { A, B, Code, Commands, DocTable, Keys, List, P } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "help",
  name: "When something's wrong",
  title: "When something's wrong",
  lede: "What people run into, and what to do about it.",
  sections: [
    {
      id: "not-listed",
      title: "A service isn't listed",
      body: (
        <List
          items={[
            <>
              Press <B>Rescan folder</B>, the round arrow beside Services, if the repo is new.
            </>,
            <>Look at the end of the list: it may say that a service is hidden. Click there to show it.</>,
            <>
              Add it with <B>Add service folder</B>, the plus beside it. Auxin skips folders called <Code>data</Code>, <Code>logs</Code>, <Code>build</Code> and
              some more: <A to="/docs/workspace#where">where it looks</A>.
            </>,
          ]}
        />
      ),
      find: "missing not found repo folder",
    },
    {
      id: "not-found",
      title: "Command not found",
      body: (
        <>
          <P>The command works in your terminal, but in Auxin its log says that npm, python or another program isn't there.</P>
          <List
            items={[
              <>
                Quit Auxin and open it again if you have just installed the program or changed <Code>.zshrc</Code> or <Code>.bashrc</Code>. Auxin reads your
                shell's variables once, when it starts.
              </>,
              "If it is an alias or a function of your shell, write out what it stands for.",
              <>
                For Python, check that <B>Use Python virtualenv</B> is on in the service's settings.
              </>,
            ]}
          />
        </>
      ),
      find: "command not found exit code 127 nvm node npm python path zsh",
    },
    {
      id: "port-in-use",
      title: "Port already in use",
      body: (
        <>
          <P>
            Another program has the port your service wants. If it is one of your services, Auxin names it. Else it is often one that is still running in a
            terminal. On macOS and Linux, this shows which program it is; use your port:
          </P>
          <Commands lines={["lsof -nP -iTCP:4000 -sTCP:LISTEN"]} label="Copy command" />
          <P>On Windows:</P>
          <Commands lines={["netstat -ano | findstr :4000"]} label="Copy command" />
          <P>
            End that program, or give your service another port, for example with <Code>PORT=4001</Code> before its command or as a variable in its{" "}
            <A to="/docs/fix-a-command#variables">settings</A>.
          </P>
        </>
      ),
      find: "EADDRINUSE address already in use port taken occupied kill process",
    },
    {
      id: "waits",
      title: "A group waits and then gives up",
      body: (
        <>
          <P>
            The message says which service it waited for. If that service does run, Auxin is waiting for the wrong sign. Open <B>Start order</B> and choose
            another one under <B>Ready when</B>:
          </P>
          <DocTable
            first="even"
            head={["It says", "Try"]}
            rows={[
              [
                "Waiting for port 4020",
                <>
                  Another port in the rule <B>port is open</B>, or fix the one in the command
                </>,
              ],
              ["Waiting for its log to say …", "Check the text. It has to appear in the log since the last start."],
              [
                "Waiting for its containers",
                <>
                  Look at the service's log, or at <Code>docker compose ps</Code>
                </>,
              ],
              [
                "Couldn't tell whether this service has it",
                <>
                  The rule <B>time is up</B>
                </>,
              ],
            ]}
          />
          <P>
            <A to="/docs/ready-when">Ready when</A> explains what each rule waits for.
          </P>
        </>
      ),
      find: "didn't become ready in 60 s stuck starting timeout",
    },
    {
      id: "slow-stop",
      title: "Stop takes 5 seconds",
      body: (
        <P>
          The service doesn't end when it is asked to, so Auxin kills it after 5 seconds. A Node service with OpenTelemetry loaded through{" "}
          <Code>NODE_OPTIONS</Code> does that: <A to="/docs/opentelemetry#node">one line</A> in its code helps. For others, have the code exit on SIGTERM.
        </P>
      ),
      find: "slow restart sigterm hang shutdown",
    },
    {
      id: "port-unknown",
      title: "A flow doesn't know a service's port",
      body: (
        <P>
          Start the service once, and Auxin remembers where it listens. Or write its address under <B>Service URLs</B> in the <B>Environment</B> panel of the
          flow.
        </P>
      ),
      find: "Auxin doesn't know port yet base url",
    },
    {
      id: "only-logs",
      title: "A request shows only log lines",
      body: (
        <>
          <P>
            Then no service sent a trace of it. Open <B>Traces</B> in the sidebar and choose <B>Services</B>: it says for each one what is missing, and{" "}
            <A to="/docs/traces#services">what to do</A>. Things that are easy to miss:
          </P>
          <List
            items={[
              "The service has to be started again after you turn on a switch or add a package.",
              <>
                In Node, ES modules need <A to="/docs/opentelemetry#node">one more option</A>.
              </>,
              <>An exporter for gRPC doesn't reach Auxin. Use the one for HTTP.</>,
              <>An address for traces that is written in the service's code can't be changed by Auxin.</>,
            ]}
          />
        </>
      ),
      find: "no spans no traces opentelemetry missing empty journey",
    },
    {
      id: "trail-ends",
      title: "The trail ends at a queue",
      body: (
        <P>
          Not every queue library passes a trace on. <A to="/docs/queues">Queues and workers</A> says which do, and has the lines for those that don't. Check as
          well that the worker runs and that its own traces arrive.
        </P>
      ),
      find: "nobody seen picking it up yet worker missing bullmq redis sqs",
    },
    {
      id: "own-collector",
      title: "“Auxin can't receive traces”",
      body: (
        <P>
          Other programs have both ports that Auxin tries, 4318 and 4319. Close one of them, such as a collector or another tool for traces, and open Auxin
          again.
        </P>
      ),
      find: "OTLP receiver is off jaeger collector 4318 4319",
    },
    {
      id: "cli",
      title: "The auxin command doesn't work",
      body: (
        <DocTable
          first="even"
          head={["It says", "What to do"]}
          rows={[
            [
              "command not found",
              <>
                <A to="/docs/auxin-command#install">Install it</A>. If you have, its folder isn't on your PATH yet; how to add it is there too.
              </>,
            ],
            ["Auxin isn't running", "Open the app. It does the work."],
            ["No folder is open in Auxin", "Open your workspace in the app first."],
            ["There is no group or service called …", "It looks in the workspace that is open in Auxin. Another one may be."],
            [
              "This build of Auxin comes without it",
              <>
                This build has no command in it. Build Auxin with <Code>npm run build:app</Code>.
              </>,
            ],
          ]}
        />
      ),
      find: "cli terminal not running",
    },
    {
      id: "unreadable",
      title: "A file in .auxin can't be read",
      body: (
        <P>
          Usually git left a conflict in it. Auxin says which file it is and doesn't write over it. Open the file, remove the conflict marks, and save it; Auxin
          reads it again by itself.
        </P>
      ),
      find: "merge conflict json parse error topology.json flow env",
    },
    {
      id: "first-launch",
      title: "macOS or Windows won't open Auxin",
      body: (
        <P>
          Auxin isn't signed yet, so a downloaded copy has to be allowed once. The <A to="/download">download page</A> shows how. One you built on the same
          machine opens without that.
        </P>
      ),
      find: "gatekeeper damaged smartscreen unidentified developer quarantine",
    },
    {
      id: "report",
      title: "Something else",
      body: (
        <P>
          Try a word in the search (<Keys>⌘K</Keys> on this page). If the docs don't help,{" "}
          <A to="https://github.com/Venkey-doki/Auxin/issues">open an issue on GitHub</A> with your system, what you did and what you saw.
        </P>
      ),
      find: "bug report issue github support contact",
    },
  ],
};
