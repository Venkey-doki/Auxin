import { A, Code, CodeFile, Commands, DocTable, List, Note, P, Terminal } from "@/components/doc";
import { SHOW_MCP } from "@/content/site";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "scripts",
  name: "Scripts and agents",
  title: "Use Auxin in scripts and with coding agents",
  lede: "Bring your stack up, run a flow and act on how it ended, from a script or from the agent that writes your code.",
  sections: [
    {
      id: "script",
      title: "A script that tests your stack",
      body: (
        <>
          <P>
            The <A to="/docs/auxin-command#exit-codes">exit codes</A> are made for this: a failed start or a failed flow ends the script.
          </P>
          <CodeFile
            name="scripts/smoke.sh"
            code={`
#!/bin/sh
set -e

auxin up checkout
auxin flow run Checkout --wait
echo "Checkout works, and no worker was seen to fail."
`}
          />
          <P>
            <Code>--wait</Code> is what makes the last line true. Without it, the flow passes as soon as the responses are fine. With it, a worker that failed
            makes the run fail:
          </P>
          <Terminal
            command="auxin flow run Checkout --wait"
            prints={`
✓ Sign in  200  38 ms
✓ Place the order  201  96 ms
...
Checkout failed. The responses were fine, but email-worker failed at this step of
Place the order: picked up a message from "emails" (RabbitMQ).
`}
          />
          <P>
            A message that nobody was seen picking up doesn't make it fail: the run waits 2 minutes for it, then passes. So the worker has to run and{" "}
            <A to="/docs/queues">send traces</A>.
          </P>
          <Note>
            The app has to be open on the machine where the script runs. In a script the command doesn't offer to open it, but ends with 2. So this is no
            replacement for tests on a CI server.
          </Note>
          <P>
            The example <A to="/examples/check-from-a-script">Check the stack from a script</A> has a longer one, with services to try it on.
          </P>
        </>
      ),
      find: "bash shell smoke test ci pipeline automation git hook pre-push",
    },
    {
      id: "tell-apart",
      title: "Tell a failure from a mistake",
      body: (
        <CodeFile
          name="In a shell script"
          code={`
auxin flow run Checkout
case $? in
  0) echo "It works." ;;
  1) echo "Something is broken. Look at the run in Auxin." ;;
  *) echo "It didn't run. Is Auxin open, and the name right?" ;;
esac
`}
        />
      ),
      find: "exit code 0 1 2",
    },
    {
      id: "status",
      title: "Read the status",
      body: (
        <>
          <Commands
            lines={[
              "# the services that have crashed",
              "auxin status --json | jq -r '.services[] | select(.status == \"crashed\") | .name'",
              "",
              "# the port of one of them",
              "auxin status --json | jq '.services[] | select(.name == \"api-gateway\") | .port'",
            ]}
          />
          <DocTable
            head={["Field", "Holds"]}
            rows={[
              [
                <Code>workspace</Code>,
                <>
                  <Code>name</Code> and <Code>root</Code>, or null if no folder is open
                </>,
              ],
              [
                <Code>groups</Code>,
                <>
                  For each its <Code>id</Code>, <Code>name</Code> and the names of its <Code>services</Code>
                </>,
              ],
              [
                <Code>services</Code>,
                <>
                  <Code>id</Code>, <Code>name</Code>, <Code>status</Code>, <Code>port</Code>, <Code>pid</Code>, <Code>startedAt</Code> in milliseconds, and{" "}
                  <Code>external</Code> for one that runs outside Auxin
                </>,
              ],
              [
                <Code>alsoRunning</Code>,
                <>
                  The same for services of other workspaces, with their <Code>workspace</Code>
                </>,
              ],
              [
                <Code>otel</Code>,
                <>
                  The <Code>port</Code> that traces are received on, or null
                </>,
              ],
            ]}
          />
          <P>
            A status is one of <Code>starting</Code>, <Code>running</Code>, <Code>stopping</Code>, <Code>stopped</Code>, <Code>exited</Code> and{" "}
            <Code>crashed</Code>.
          </P>
        </>
      ),
      find: "json jq parse status",
    },
    {
      id: "record",
      title: "Read the record of a run",
      body: (
        <>
          <Commands
            lines={[
              "# each request with its status and time",
              "auxin flow run Checkout --json | jq '.steps[] | {name, state, status, ms}'",
              "",
              "# the checks that failed",
              "auxin flow run Checkout --json | jq '.steps[].checks[] | select(.ok | not)'",
            ]}
          />
          <DocTable
            head={["Field", "Holds"]}
            rows={[
              [
                <Code>status</Code>,
                <>
                  <Code>passed</Code> or <Code>failed</Code>, by the responses
                </>,
              ],
              [<Code>env</Code>, "The environment"],
              [
                <Code>steps</Code>,
                <>
                  For each request <Code>name</Code>, <Code>method</Code>, <Code>url</Code>, <Code>state</Code>, <Code>status</Code>, <Code>ms</Code>,{" "}
                  <Code>checks</Code>, <Code>error</Code>, <Code>request</Code>, <Code>response</Code>
                </>,
              ],
              [
                <Code>steps[].journey</Code>,
                <>
                  What it led to, if services send traces: <Code>service</Code>, <Code>text</Code>, <Code>ms</Code>, <Code>ok</Code>
                </>,
              ],
              [
                <Code>failedWork</Code>,
                <>
                  Only with <Code>--wait</Code> and only if there is any: <Code>step</Code>, <Code>service</Code>, <Code>text</Code> and <Code>state</Code>,
                  which is <Code>failed</Code> or <Code>unfinished</Code>
                </>,
              ],
            ]}
          />
          <P>
            The same record is saved in <Code>.auxin/runs</Code>. Secrets are hidden in both.
          </P>
        </>
      ),
      find: "json jq result failedWork journey",
    },
    {
      id: "agents",
      title: "Let a coding agent use it",
      body: (
        <>
          <P>
            An agent that can run commands can use all of this: change the code, restart the service, run the flow, and read which service failed. Put this into
            the file your agent reads, such as <Code>AGENTS.md</Code> or <Code>CLAUDE.md</Code>, with your own names:
          </P>
          <CodeFile
            name="AGENTS.md"
            code={`
## Running the services

The services run in Auxin, which is open on this machine.
Don't start them yourself.

- \`auxin status\` shows what runs and on which port.
- \`auxin up checkout\` starts the group and waits until it is ready.
- To restart one service: \`auxin down orders-service\`, then
  \`auxin up orders-service\`.
- \`auxin logs orders-service -n 200\` shows its latest log lines.

After a change, run \`auxin flow run Checkout --wait\`. Exit code 0 means it passed,
1 means it failed, 2 means it couldn't run. The output names the
service that failed.

Flows are JSON files in .auxin/flows, described by .auxin/schema/flow-2.json.
Never read or change .auxin/env/*.secret.json.
`}
          />
          <List
            items={[
              <>
                Auxin reads the flow files again before every <Code>auxin flow run</Code>, so an agent can write a flow and run it at once.
              </>,
              <>
                Secrets are hidden in everything <Code>auxin flow run</Code> prints.
              </>,
            ]}
          />
          {SHOW_MCP && (
            <P>
              An <A to="/mcp">MCP server</A> is planned, so that agents can ask Auxin directly. It isn't there yet.
            </P>
          )}
        </>
      ),
      find: "ai agent claude code cursor copilot codex mcp llm",
    },
    {
      id: "wait",
      title: "What --wait looks at",
      body: (
        <>
          <P>
            After the last request it waits until nothing new has come for 6 seconds, or for 2 minutes at most if work is still going on or a message lies
            unread. It then judges every message that a request led to:
          </P>
          <DocTable
            first="even"
            head={["The message", "The run"]}
            rows={[
              ["Was handled, at the first try or a later one", "Passes"],
              ["Failed at the last try that was seen", "Fails, as failed"],
              ["Is still being handled, or waits for Celery's next try", "Fails, as unfinished"],
              ["Was picked up by nobody that was seen", "Passes, as its reader may send no traces"],
            ]}
          />
          <P>
            If your queue waits longer than 6 seconds between tries, set <Code>trace.graceMs</Code> in the <A to="/docs/flows#file">flow file</A> to more than
            that pause. The wait then lasts at least as long. It needs <A to="/docs/queues">traces from the worker</A>.
          </P>
        </>
      ),
      find: "queue worker background unfinished celery retry",
    },
  ],
};
