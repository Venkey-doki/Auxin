import { A, B, Code, CodeFile, Commands, DocTable, P, Terminal } from "@/components/doc";
import type { Example } from "./types";
import flow from "./files/agent/ask-the-agent.flow.json?raw";
import main from "./files/agent/main.py?raw";
import openai from "./files/agent/main.openai.py?raw";
import requirements from "./files/agent/requirements.txt?raw";

export const example: Example = {
  slug: "watch-an-agent",
  title: "Watch an agent work",
  sentence: "A support agent in Python asks a model, looks up an order and asks again. See each step with its tokens, without a Langfuse server.",
  uses: [
    { name: "FastAPI", color: "#7aa2f7" },
    { name: "Langfuse SDK", color: "#c49bf2" },
    { name: "a tool", color: "#e0b46c" },
    { name: "a model", color: "#6fd6bd" },
  ],
  needs: "Python 3.11 or newer",
  lede: "A small support agent asks a model, uses a tool and asks again. The Langfuse SDK records it, and Auxin shows it: no Langfuse server, no account and no key.",
  have: [
    "A Python service with an agent, a tool and two model calls, recorded by the Langfuse SDK.",
    "The agent's work as steps under the request: which model, which tool, how long, how many tokens.",
    "Prompts and answers that show only when you open them.",
  ],
  steps: [
    {
      id: "service",
      title: "The service",
      brings: ["service"],
      body: (
        <>
          <Commands lines={["mkdir -p agent/shop-agent agent/.auxin/flows", "cd agent"]} />
          <CodeFile name="agent/shop-agent/requirements.txt" code={requirements} />
          <Commands lines={["cd shop-agent", "python3 -m venv .venv", ".venv/bin/pip install -r requirements.txt", "cd .."]} />
          <P>
            On Windows, write <Code>py</Code> for <Code>python3</Code> and <Code>.venv/Scripts</Code> for <Code>.venv/bin</Code>.
          </P>
        </>
      ),
    },
    {
      id: "agent",
      title: "The agent, its tool and its model",
      brings: ["agent", "model", "tool", "again"],
      body: (
        <>
          <P>
            Each <Code>@observe</Code> says what a function is: an agent, a tool or a call to a model, which Langfuse calls a generation. That is all Auxin
            needs.
          </P>
          <P>
            The model here is a stand-in. It takes its time and gives the same two answers, so the example costs nothing. The token counts are made up, too. At
            the end you put a real one in its place.
          </P>
          <CodeFile name="agent/shop-agent/main.py" code={main} />
        </>
      ),
    },
    {
      id: "switch",
      title: "One switch in Auxin",
      body: (
        <>
          <P>
            Open the <Code>agent</Code> folder in Auxin. In the settings of <Code>shop-agent</Code>, turn on <B>Receive Langfuse traces in Auxin</B>. The switch
            is there because Auxin found the SDK in <Code>requirements.txt</Code>, and no keys for it.
          </P>
          <P>
            When it starts the service, Auxin now gives the SDK its own address and placeholder keys. Nothing goes to Langfuse's cloud. If you want to see a
            step while it is still going on, turn on <B>Show steps while they run</B> as well.
          </P>
          <P>
            Then press Start. The command is <Code>uvicorn main:app --reload</Code>, and Auxin found that by itself.
          </P>
        </>
      ),
    },
    {
      id: "ask",
      title: "Ask it something",
      body: (
        <>
          <CodeFile name="agent/.auxin/flows/ask-the-agent.flow.json" code={flow} />
          <P>
            Open <B>Ask the agent</B> under <B>Flows</B> and press <B>Run flow</B>. The answer is back after 1.3 seconds, and the <B>Trace</B> tab says where
            they went. In a terminal:
          </P>
          <Terminal
            command={`auxin flow run "Ask the agent" --wait`}
            prints={`
✓ Where is my order?  200  1303 ms

Where is my order?
  ✓ shop-agent  agent support_agent started  1264 ms
  ✓ shop-agent  asked stand-in-1 (120 in · 9 out)  604 ms
  ✓ shop-agent  used tool find_order  54 ms
  ✓ shop-agent  asked stand-in-1 (180 in · 16 out)  605 ms

Ask the agent passed.
`}
          />
        </>
      ),
    },
    {
      id: "read",
      title: "Read what it did",
      body: (
        <>
          <P>In the app, open a step for more:</P>
          <DocTable
            head={["Step", "What you find"]}
            rows={[
              ["Agent", "The tokens of all its model calls together: 325 here. The cost, too, if the SDK reports one. Auxin never guesses it."],
              ["Model call", "The model's name, and its tokens in and out."],
              ["Tool", "What went in and what came out: here the order's number, and where the order is."],
            ]}
          />
          <P>
            <B>Prompt</B>, <B>Answer</B>, <B>Input</B> and <B>Output</B> stay closed until you open them, and Auxin never writes them to disk from a trace. The
            answer that the flow got back as a response is saved with the run, like every response.
          </P>
        </>
      ),
    },
    {
      id: "real",
      title: "Put a real model in",
      body: (
        <>
          <P>
            This is the same agent with OpenAI. Add a line <Code>openai==3.76.1</Code> to <Code>requirements.txt</Code>, and install again:
          </P>
          <Commands lines={["cd shop-agent", ".venv/bin/pip install -r requirements.txt", "cd .."]} />
          <P>
            In the settings of <Code>shop-agent</Code>, add <Code>OPENAI_API_KEY</Code> with your key under <B>Environment variables</B>. Then put this in place
            of the old file, and restart the service:
          </P>
          <CodeFile name="agent/shop-agent/main.py" code={openai} />
          <P>
            The client comes from the Langfuse SDK, so every call is recorded with its real tokens and needs no <Code>@observe</Code>. Keep the line with{" "}
            <Code>get_client()</Code>: without it, the first request and the agent's work are two separate traces.
          </P>
          <P>
            The flow looks for the word “packed” in the answer, and a real model may put it differently. We ran this file with a local stand-in for OpenAI's API
            that asks for the tool in the same way, not with OpenAI itself. Other SDKs work too: see <A to="/docs/agents-and-models">Agents and models</A>.
          </P>
        </>
      ),
    },
  ],
  // The model is asked twice, and stands there twice.
  places: [
    { id: "service", name: "shop-agent", short: "service", about: "Python, port 8000", kind: "service", color: "#7aa2f7", at: [40, 11], label: "right" },
    { id: "agent", name: "support_agent", short: "agent", about: "the agent", kind: "service", color: "#c49bf2", at: [44, 36], label: "left" },
    { id: "model", name: "stand-in-1", short: "model", about: "first call", kind: "service", color: "#6fd6bd", at: [73, 55], label: "right" },
    { id: "tool", name: "find_order", short: "tool", about: "a tool", kind: "service", color: "#e0b46c", at: [58, 82], label: "below" },
    { id: "again", name: "stand-in-1", short: "model", about: "second call", kind: "service", color: "#6fd6bd", at: [27, 66], label: "left" },
  ],
  way: [
    [36, -6],
    { to: "service" },
    { to: "agent" },
    { to: "model", prints: [{ who: "shop-agent", did: "asked stand-in-1 (120 in · 9 out)", ms: 604 }] },
    { to: "tool", prints: [{ who: "shop-agent", did: "used tool find_order", ms: 54 }] },
    { to: "again", prints: [{ who: "shop-agent", did: "asked stand-in-1 (180 in · 16 out)", ms: 605 }] },
    { to: "agent", prints: [{ who: "shop-agent", did: "agent support_agent", ms: 1264 }] },
  ],
  send: "Watch a question go through",
};
