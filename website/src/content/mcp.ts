/** The planned MCP server. Nothing here exists yet, except the commands in `today`. */

/** The places an answer could come from. `services` is what Auxin knows about each one: running or not, and on which port. */
export type Stop = "auxin" | "services" | "logs" | "trace" | "flow";
export const STOPS: Record<Stop, string> = { auxin: "Auxin", services: "Services", logs: "Logs", trace: "Trace", flow: "Flow" };

export interface Question {
  ask: string;
  /** Where the request goes, in order, and what it finds there. Sample data. */
  way: { at: Stop; found: string }[];
  answer: string;
}
export const QUESTIONS: Question[] = [
  {
    ask: "Why did the last order fail?",
    way: [
      { at: "auxin", found: "run Checkout" },
      { at: "trace", found: "ends in email-worker" },
      { at: "logs", found: "error 429" },
    ],
    answer: "The order was saved, but its email was never written. email-worker asked gpt-4o-mini, which answered 429: too many requests.",
  },
  {
    ask: "Is everything running?",
    way: [
      { at: "auxin", found: "4 services" },
      { at: "services", found: "3 of 4 running" },
    ],
    answer: "Not quite. api-gateway, auth-service and orders-service are running. email-worker has crashed.",
  },
  {
    ask: "Does checkout still work?",
    way: [
      { at: "auxin", found: "flow Checkout" },
      { at: "flow", found: "3 of 3 passed" },
      { at: "trace", found: "work has ended" },
    ],
    answer: "Yes. All 3 requests of the Checkout flow passed, and the email that the order led to was written too.",
  },
];

/** What it is planned to offer, and what does the same today. */
export const TOOLS: { name: string; would: string; today: string; note?: string }[] = [
  { name: "start", would: "Start a group in its order, or one service, and answer once it is ready.", today: "auxin up checkout" },
  { name: "stop", would: "Stop a group or a service.", today: "auxin down checkout" },
  { name: "status", would: "Say which services are running, and on which port.", today: "auxin status --json" },
  { name: "read_logs", would: "Read the last lines a service or a group has logged.", today: "auxin logs email-worker -n 50" },
  { name: "run_flow", would: "Run a flow and say which request, or which work behind it, failed.", today: "auxin flow run checkout --wait --json" },
  {
    name: "read_trace",
    would: "Follow one request through every service it reached.",
    today: "auxin flow run checkout --wait --json",
    note: "For the requests of a flow. Other requests are under Traces in the app.",
  },
];

/** What an agent sees today, cut to the lines that matter. The names of the fields are the command's own. */
export const SESSION = `
$ auxin flow run checkout --wait --json
{
  "flow": "Checkout",
  "status": "passed",
  "failedWork": [
    {
      "step": "Create order",
      "service": "email-worker",
      "text": "picked up a message from \\"emails\\" (BullMQ)",
      "state": "failed"
    }
  ]
}
$ echo $?
1
$ auxin logs email-worker -n 50
`;

export const EXIT_CODES: [string, string][] = [
  ["0", "It worked."],
  ["1", "What you asked for failed."],
  ["2", "It couldn't be tried: Auxin is closed, or a name is wrong."],
];

export const FOR_AGENTS = `
## Local services

They run in Auxin. Use the auxin command.
Don't start them yourself.

- auxin status --json
  Every service, its state and its port.
- auxin up <name>
  Start a service or a group. Waits until ready.
- auxin logs <name> -n 200
  The last lines it has logged.
- auxin flow run <name> --wait --json
  Test the services from end to end.

Exit codes: 0 it worked, 1 it failed,
2 it could not be tried.
`;
