import { A, B, Code, Commands, DocTable, H3, Keys, List, Note, P, Terminal } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "auxin-command",
  name: "The auxin command",
  title: "The auxin command",
  lede: "Start services, read logs and run flows from your terminal. The command asks the open app to do the work, so both show the same.",
  sections: [
    {
      id: "install",
      title: "Install it",
      // The app's tests read this file: it has to name the menu entry and both shortcuts (src/components/CommandPalette.test.tsx).
      body: (
        <>
          <P>
            Pick <B>Install command line tool</B> in the command palette (<Keys exact>⌘K</Keys> on a Mac, <Keys exact>Ctrl+K</Keys> on Windows and Linux), or in
            the Auxin menu on macOS. It goes into <Code>~/.local/bin</Code>, and Auxin tells you if your terminal won't find it there.
          </P>
          <P>
            If it won't, that folder isn't on your PATH yet. On macOS and Linux, add this line at the end of your shell's startup file, such as{" "}
            <Code>~/.zshrc</Code> or <Code>~/.bashrc</Code>, and open a new terminal:
          </P>
          <Commands lines={['export PATH="$HOME/.local/bin:$PATH"']} label="Copy line" />
          <P>
            On Windows, search for “Edit environment variables for your account” in the Start menu, add <Code>%USERPROFILE%\.local\bin</Code> to <B>Path</B>{" "}
            there, and open a new terminal.
          </P>
          <List
            items={[
              "On macOS, move Auxin into Applications first. The command leads to the app where it is now, so an update of the app updates the command too.",
              <>
                To remove it, delete <Code>~/.local/bin/auxin</Code> (<Code>auxin.cmd</Code> on Windows).
              </>,
            ]}
          />
        </>
      ),
      find: "cli command line path zshrc command not found uninstall",
    },
    {
      id: "commands",
      title: "All commands",
      body: (
        <>
          <DocTable
            head={["Command", "What it does"]}
            rows={[
              [<A to="#up">auxin up</A>, "Starts a group or a service and waits until it is ready"],
              [<A to="#down">auxin down</A>, "Stops a group, a service or everything"],
              [<A to="#status">auxin status</A>, "Shows the services and what they are doing"],
              [<A to="#logs">auxin logs</A>, "Shows what services have logged"],
              [<A to="#run">auxin run</A>, "Runs a command in this terminal as one of your services"],
              [<A to="#flow-run">auxin flow run</A>, "Runs a flow and shows what each request led to"],
              [
                <>auxin help</>,
                <>
                  Explains the rest, as does <Code>--help</Code> after any command
                </>,
              ],
            ]}
          />
          <P>
            They work on the workspace that is open in Auxin. Names are those you see in the app, in upper or lower case. Put quotes around a name with spaces.
            If you mistype one, the command suggests what you may have meant.
          </P>
        </>
      ),
      find: "cli subcommands help version",
    },
    {
      id: "up",
      title: "auxin up [NAME]",
      body: (
        <>
          <P>
            Starts a group in its <A to="/docs/start-in-order">order</A>, or a single service, and returns once everything is ready. Without a name it starts
            every service of the workspace that has a command.
          </P>
          <Terminal
            command="auxin up checkout"
            prints={`
Starting 1 of 3: infra
  ✓ infra is ready
Starting 2 of 3: auth-service, orders-service
  ✓ auth-service is ready
  ✓ orders-service is ready
Starting 3 of 3: api-gateway
  ✓ api-gateway is ready
4 services are ready.
`}
          />
          <P>
            If Auxin is closed, it offers to open it. <Keys exact>Ctrl-C</Keys> cancels the start; what runs already keeps running.
          </P>
        </>
      ),
      find: "start group",
    },
    {
      id: "down",
      title: "auxin down [NAME]",
      body: (
        <>
          <P>Stops a group or a service and returns once it has ended.</P>
          <Note>
            Without a name it stops everything Auxin started, in every workspace, like <B>Stop all</B> in the sidebar.
          </Note>
        </>
      ),
      find: "stop kill",
    },
    {
      id: "status",
      title: "auxin status [--json]",
      body: (
        <>
          <Terminal
            command="auxin status"
            prints={`
shop  /Users/ann/code/shop

SERVICE         STATUS   PORT  UPTIME  GROUPS
api-gateway     running  4000  4m 12s  checkout
auth-service    running  4010  4m 21s  checkout
email-worker    stopped  -     -       -
infra           running  5432  4m 28s  checkout
orders-service  running  4020  4m 17s  checkout
`}
          />
          <P>
            A last line names services that run in other workspaces. <Code>--json</Code> prints all of it for scripts:{" "}
            <A to="/docs/scripts#status">what is in there</A>.
          </P>
        </>
      ),
      find: "list services ports",
    },
    {
      id: "logs",
      title: "auxin logs [NAME]",
      body: (
        <>
          <P>Shows the log of a service, of a group, or of the whole workspace, each line with its service's name in front.</P>
          <DocTable
            head={["Option", "What it does"]}
            rows={[
              [
                <>
                  <Code>-f</Code> <Code>--follow</Code>
                </>,
                "Keeps showing new lines until Ctrl-C",
              ],
              [
                <>
                  <Code>-n</Code> <Code>--tail</Code>
                </>,
                "How many earlier lines to begin with, 100 if you don't say",
              ],
            ]}
          />
          <Commands lines={["auxin logs -f checkout", "auxin logs orders-service -n 1000 | grep -i error"]} />
        </>
      ),
      find: "tail follow grep",
    },
    {
      id: "run",
      title: "auxin run -- COMMAND",
      body: (
        <>
          <P>
            Runs a command in your own terminal, with its colours, prompts and Ctrl-C as usual. Auxin shows the service as <B>Running outside Auxin</B> and gets
            its OpenTelemetry traces. The log stays in your terminal.
          </P>
          <Commands lines={["cd ~/code/shop/orders-service", "auxin run -- uvicorn main:app --reload"]} />
          <List
            items={[
              <>
                The folder decides which service it is. From anywhere else, say so: <Code>auxin run --name orders-service -- npm run dev</Code>.
              </>,
              <>
                Of the service's settings in Auxin, only the variables for traces reach it, those that begin with <Code>OTEL_</Code> or <Code>LANGFUSE_</Code>.
                Any you have set in the terminal win.
              </>,
              "It runs with Auxin closed too, then without traces.",
              "Auxin can't stop or restart it, and doesn't start a second one while it runs.",
              "The exit code is the command's own.",
            ]}
          />
        </>
      ),
      find: "own terminal debugger attach outside auxin",
    },
    {
      id: "flow-run",
      title: "auxin flow run NAME",
      body: (
        <>
          <P>
            The same run as with <B>Run flow</B>: the app shows it, and it is saved in the run history. Ctrl-C stops it.
          </P>
          <Terminal
            command="auxin flow run Checkout"
            prints={`
✓ Sign in  200  38 ms
✓ Place the order  201  96 ms

Sign in
  ✓ api-gateway   received POST /login  34 ms
  ✓ auth-service  received POST /sessions  21 ms

Place the order
  ✓ api-gateway     received POST /orders  94 ms
  ✓ orders-service  received POST /orders  74 ms
  ✓ orders-service  saved in postgres (INSERT orders)  6 ms
  ✓ orders-service  sent a message to "emails" (RabbitMQ)  3 ms
  ⋯ orders-service  waited 210 ms in "emails"
  ✓ email-worker    picked up a message from "emails" (RabbitMQ)  640 ms

Checkout passed.
`}
          />
          <DocTable
            head={["Option", "What it does"]}
            rows={[
              [<Code>--env NAME</Code>, "Uses this environment for this run. The one picked in Auxin stays."],
              [
                <Code>--wait</Code>,
                "Waits until the work behind the requests is over, in a queue's worker for example, and fails if that work failed. It waits 2 minutes at most.",
              ],
              [
                <Code>--json</Code>,
                <>
                  Prints the record of the run and nothing else, with secrets hidden: <A to="/docs/scripts#record">what is in there</A>.
                </>,
              ],
            ]}
          />
        </>
      ),
      find: "run flow terminal --wait --json --env",
    },
    {
      id: "exit-codes",
      title: "Exit codes",
      body: (
        <>
          <DocTable
            head={["Code", "Meaning"]}
            rows={[
              ["0", "It worked. For a flow: it passed."],
              ["1", "What you asked for failed: a service didn't start, or a flow failed or was stopped."],
              ["2", "It couldn't be tried: Auxin is closed, a name or an option is wrong, or a flow has a mistake in it."],
            ]}
          />
          <H3>The exception</H3>
          <P>
            <Code>auxin run</Code> ends with the code of the command it ran. It is 2 if that command couldn't be started.
          </P>
        </>
      ),
      find: "exit status return code",
    },
  ],
};
