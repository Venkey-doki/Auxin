import { A, B, Code, DocTable, Keys, List, Note, P } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "start-services",
  name: "Start services",
  title: "Start services and read their logs",
  lede: "Start a service with one click, read what it prints, and stop it with everything it started.",
  sections: [
    {
      id: "start",
      title: "Start one",
      body: (
        <>
          <P>
            Press the start button on a service's row in the sidebar, or open the service and press <B>Start</B>. You can also press <Keys>⌘K</Keys> and type{" "}
            <Code>start orders</Code>.
          </P>
          <P>
            The service's ticket shows its number, name, port, framework, how long it has been up, its process id and its command. Click the port to open{" "}
            <Code>http://localhost</Code> with that port in your browser. Two buttons in the top bar open the service's folder in VS Code or in Finder (File
            Explorer on Windows).
          </P>
        </>
      ),
      find: "run launch vs code editor finder",
    },
    {
      id: "states",
      title: "What the states mean",
      body: (
        <DocTable
          head={["State", "Meaning"]}
          rows={[
            ["Starting", "The process has just begun and hasn't named a port yet"],
            ["Running", "The process runs"],
            ["Stopping", "It was told to stop and is cleaning up"],
            ["Stopped", "You stopped it, or it hasn't been started"],
            ["Exited", "It ended by itself without an error, like a migration"],
            ["Crashed", "It ended by itself with an error code or a signal. Its log says which."],
            [
              "Running outside Auxin",
              <>
                You started it in your own terminal with <A to="/docs/auxin-command#run">auxin run</A>
              </>,
            ],
          ]}
        />
      ),
      find: "status crashed exit code",
    },
    {
      id: "ports",
      title: "How it knows the port",
      body: (
        <>
          <P>Once a service runs, Auxin takes the port it really listens on. Before that, it goes by the first of these:</P>
          <List
            items={[
              <>
                <Code>--port</Code>, <Code>-p</Code> or <Code>PORT=</Code> in the start command
              </>,
              <>
                A <Code>PORT</Code> variable you set for the service in Auxin
              </>,
              <>
                <Code>PORT</Code> in its <Code>.env.local</Code>, <Code>.env.development</Code> or <Code>.env</Code>
              </>,
              <>
                <Code>port=</Code> in the main block of its Python file
              </>,
              "The port it had last time",
            ]}
          />
          <P>
            If something else has the port, <A to="/docs/help#port-in-use">Port already in use</A> helps.
          </P>
        </>
      ),
      find: "port detection listening",
    },
    {
      id: "logs",
      title: "Read its log",
      body: (
        <>
          <P>
            The log follows the newest line. Scroll up and it stays where you are; a button then counts the lines that came in below, such as <B>12 new</B>, and
            takes you back down. The bar above the log has:
          </P>
          <DocTable
            head={["Button", "What it does"]}
            rows={[
              ["Filter lines", "Shows only the lines with your text in them. Upper and lower case don't matter."],
              ["Only errors", "Shows only lines with a word such as error, exception, failed, fatal or panic. They are tinted red either way."],
              ["Timestamps", "Shows when each line came in, to the millisecond"],
              ["Wrap lines", "Breaks long lines instead of running off to the right"],
              ["Clear logs", "Empties the log in Auxin"],
            ]}
          />
          <P>
            Auxin keeps the last 10,000 lines of each service, in memory only. They are gone when you quit. If a program asks for something, type the answer
            into the field below its log.
          </P>
        </>
      ),
      find: "stdin input prompt repl search log tail scrollback ansi colours",
    },
    {
      id: "running-now",
      title: "See everything that runs",
      body: (
        <P>
          <B>Running now</B> (<Keys>⌘0</Keys>) shows the workspace's running services side by side. Switch between <B>Columns</B>, <B>Grid</B> and <B>Merged</B>
          , which prints all of them in one stream. To keep a set of services together, make a <A to="/docs/groups">group</A>.
        </P>
      ),
    },
    {
      id: "stop",
      title: "Stop, restart and quit",
      body: (
        <>
          <List
            items={[
              <>
                <B>Stop</B> ends the service and every process it started. They are asked first (SIGTERM, or Ctrl-C on Windows). Whatever is still there after
                five seconds is killed.
              </>,
              <>
                <B>Stop all</B> at the bottom of the sidebar stops everything Auxin started, in every workspace.
              </>,
              "Quitting Auxin does the same, but gives services two and a half seconds. It also ends what a service left running when it finished by itself.",
            ]}
          />
          <Note>
            What detaches on purpose goes on without Auxin: daemons, and containers from <Code>docker compose up -d</Code>. Use <Code>docker compose up</Code>{" "}
            without <Code>-d</Code> if you want them to stop with the rest.
          </Note>
        </>
      ),
      find: "kill orphan zombie process sigterm sigkill quit",
    },
  ],
};
