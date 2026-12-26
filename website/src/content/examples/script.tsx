import { A, Code, CodeFile, Commands, DocTable, Note, P, Terminal } from "@/components/doc";
import { SHOW_MCP } from "@/content/site";
import type { Example } from "./types";
import agents from "./files/jobs/AGENTS.md?raw";
import check from "./files/jobs/check.sh?raw";
import flow from "./files/jobs/no-address.flow.json?raw";

export const example: Example = {
  slug: "check-from-a-script",
  title: "Check the stack from a script",
  sentence: "Start everything, run a flow, wait for the workers and stop again, with an exit code that a script or a coding agent can act on.",
  uses: [
    { name: "shell script", color: "#6fd6bd" },
    { name: "auxin command", color: "#c49bf2" },
    { name: "BullMQ", color: "#a9b8d6", queue: true },
    { name: "worker", color: "#e0b46c" },
    { name: "exit code", color: "#7aa2f7" },
  ],
  needs: "Docker, Node 22.15 or newer, jq and the finished “Follow a job” example",
  lede: "One script starts the stack, runs a flow, waits for the work behind it and stops everything again. It fails when a worker fails, even if every response was fine.",
  have: [
    "A script that brings a stack up, checks it and takes it down again.",
    "An exit code that also tells you when a worker failed after the answer.",
    "A few lines that teach a coding agent to check its own changes.",
  ],
  steps: [
    {
      id: "stack",
      title: "The stack to check",
      brings: ["api", "queue", "worker"],
      body: (
        <>
          <P>
            This one starts where <A to="/examples/follow-a-job">Follow a job through Redis and a worker</A> ends: with the <Code>jobs</Code> folder, the group
            Emails and the flow Order emails. You also need the <A to="/docs/auxin-command">auxin command</A> and <Code>jq</Code>, which reads JSON.
          </P>
          <P>The command asks the open app to do the work, so keep Auxin open.</P>
        </>
      ),
    },
    {
      id: "fails",
      title: "A flow that has to fail",
      brings: ["flow"],
      body: (
        <>
          <P>To trust a check, you need to see it fail. This order has no email address. The API takes it anyway, and the worker can't send the email.</P>
          <CodeFile name="jobs/.auxin/flows/no-address.flow.json" code={flow} />
          <P>Start the stack and run it, first as it is:</P>
          <Commands lines={["auxin up Emails"]} label="Copy command" />
          <Terminal
            command={`auxin flow run "Order without an address"`}
            prints={`
✓ Order without an address  202  8 ms

Order without an address
  ✓ api     received POST /orders  5 ms
  ✓ api     sent a message to "emails" (BullMQ)  4 ms
  ⋯ api     waited 2 ms in "emails"
  ✗ worker  picked up a message from "emails" (BullMQ)  2 ms  failed
  ✗ worker  picked up a message from "emails" (BullMQ)  4 ms  failed

Order without an address passed.
`}
          />
          <P>
            It passed, although the worker's lines say failed: on its own, the command judges only the responses. The lines are what Auxin has heard so far. In
            the first seconds after a start there may be none.
          </P>
          <P>
            With <Code>--wait</Code>, Auxin follows the job to its end and judges that, too:
          </P>
          <Terminal
            command={`auxin flow run "Order without an address" --wait`}
            prints={`
✓ Order without an address  202  4 ms

Order without an address
  ✓ api     received POST /orders  3 ms
  ✓ api     sent a message to "emails" (BullMQ)  2 ms
  ⋯ api     waited 1 ms in "emails"
  ✗ worker  picked up a message from "emails" (BullMQ)  1 ms  failed
  ✗ worker  picked up a message from "emails" (BullMQ)  3 ms  failed

Order without an address failed. The responses were fine, but worker
failed at this step of Order without an address: picked up a message
from "emails" (BullMQ).
`}
          />
          <P>The worker tried twice, as the job allows. Had the second attempt worked, the run would have passed.</P>
        </>
      ),
    },
    {
      id: "script",
      title: "The script",
      brings: ["script"],
      body: (
        <>
          <CodeFile name="jobs/check.sh" code={check} />
          <P>
            <Code>auxin up</Code> comes back once every service is ready, so there is no <Code>sleep</Code>. The <Code>trap</Code> stops the group however the
            script ends. And <Code>--json</Code> prints nothing but the run's record, with secrets hidden.
          </P>
          <Commands lines={["chmod +x check.sh", "./check.sh", `./check.sh "Order without an address"`]} />
          <P>The first run ends with 0. The second ends with 1, and says why:</P>
          <CodeFile name="Output" copy={false} code={`worker failed: picked up a message from "emails" (BullMQ)`} />
        </>
      ),
    },
    {
      id: "codes",
      title: "What the exit codes mean",
      body: (
        <>
          <DocTable
            head={["Code", "Meaning"]}
            rows={[
              [
                "0",
                <>
                  Everything passed. With <Code>--wait</Code>, no worker was seen to fail either.
                </>,
              ],
              [
                "1",
                <>
                  Something you asked for failed: a service didn't get ready, a check didn't hold, or with <Code>--wait</Code> a worker gave up or was still
                  busy after 2 minutes.
                </>,
              ],
              ["2", "It couldn't be tried: Auxin is closed, there is no flow of that name, or a variable has no value."],
            ]}
          />
          <P>Tell 1 and 2 apart. After a 1, look at the code you changed. After a 2, look at the command.</P>
        </>
      ),
    },
    {
      id: "json",
      title: "Read the record",
      body: (
        <>
          <P>
            The script leaves the record in <Code>run.json</Code>. It has every request with its checks and its journey. Two things to ask it:
          </P>
          <Terminal
            command={`jq -r '.steps[] | "\\(.state)  \\(.name)"' run.json`}
            prints={`
passed  One order
passed  Ben's order
passed  Cleo's order
`}
          />
          <Commands lines={[`jq -r '.steps[].journey[]? | select(.kind == "wait").text' run.json`]} label="Copy command" />
          <CodeFile
            name="Output"
            copy={false}
            code={`
waited 1 ms in "emails"
waited 415 ms in "emails"
waited 825 ms in "emails"
`}
          />
          <P>
            Add <Code>run.json</Code> to <Code>.gitignore</Code>: it holds the responses.
          </P>
        </>
      ),
    },
    {
      id: "agent",
      title: "Let a coding agent use it",
      body: (
        <>
          <P>
            An agent that can use a terminal can use all of this. Put these lines where yours looks for instructions, such as <Code>AGENTS.md</Code> or{" "}
            <Code>CLAUDE.md</Code>:
          </P>
          <CodeFile name="jobs/AGENTS.md" code={agents} />
          <P>
            It can write flows, too. They are plain files, and Auxin reads them again before each run, so a flow it has just written runs as it is on disk. You
            see every run in the app while it happens.
          </P>
          <Note title="Not for a CI server">
            The app has to be open on the same machine. It is a check for your desk, before you push.
            {SHOW_MCP && (
              <>
                {" "}
                An MCP server for agents is <A to="/mcp">planned</A>.
              </>
            )}
          </Note>
        </>
      ),
    },
  ],
  places: [
    { id: "script", name: "check.sh", short: "script", about: "your script", kind: "service", color: "#6fd6bd", at: [30, 16], label: "above" },
    { id: "flow", name: "auxin flow run", short: "flow", about: "in the open app", kind: "service", color: "#c49bf2", at: [60, 32], label: "right" },
    { id: "api", name: "api", about: "answers 202", kind: "service", color: "#7aa2f7", at: [41, 49], label: "left" },
    { id: "queue", name: "emails", about: "a BullMQ queue", kind: "queue", color: "#a9b8d6", at: [64, 64], label: "right" },
    { id: "worker", name: "worker", about: "can fail later", kind: "service", color: "#e0b46c", at: [38, 86], label: "below" },
  ],
  way: [
    { to: "script", prints: [{ who: "auxin up", did: "3 services are ready" }] },
    { to: "flow" },
    { to: "api", prints: [{ who: "the flow", did: "Order without an address: 202", ms: 4 }] },
    { to: "queue", waits: { ms: 500, print: { who: "worker", did: "picked up a message", ms: 1, failed: true } } },
    { to: "worker", prints: [{ who: "worker", did: "picked up a message", ms: 3, failed: true }] },
    [5, 68],
    [4, 36],
    { to: "script", prints: [{ who: "check.sh", did: "exit code 1", failed: true }] },
  ],
  send: "Watch the script run",
};
