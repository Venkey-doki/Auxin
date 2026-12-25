import { A, B, Code, CodeFile, Commands, DocTable, Note, P, Terminal } from "@/components/doc";
import type { Example } from "./types";
import apiPackage from "./files/shop/api.package.json?raw";
import api from "./files/shop/api.server.js?raw";
import compose from "./files/shop/compose.yaml?raw";
import worker from "./files/shop/worker.main.py?raw";
import requirements from "./files/shop/worker.requirements.txt?raw";

export const example: Example = {
  slug: "start-a-small-shop",
  title: "Start a small shop with one button",
  sentence: "An API in Node, a worker in Python and the Redis between them. One button starts them in the right order.",
  uses: [
    { name: "Redis", color: "#f08a9b" },
    { name: "Node API", color: "#7aa2f7" },
    { name: "Python worker", color: "#e0b46c" },
  ],
  needs: "Docker, Node 20 or newer and Python 3.11 or newer",
  lede: "Three services that need each other, started in the right order from one button, with all their logs side by side.",
  have: [
    "A folder with an API in Node, a worker in Python and a compose file for Redis.",
    "A group in Auxin that starts Redis first, then the API, then the worker, each once the one before is ready.",
    "An order that goes in through the API and comes out packed, and one log that shows both services at work.",
  ],
  steps: [
    {
      id: "redis",
      title: "Make the folder, and Redis in it",
      brings: ["redis"],
      body: (
        <>
          <P>Open a terminal where you keep your code. Each service gets a folder of its own:</P>
          <Commands lines={["mkdir -p shop/api shop/worker", "cd shop"]} />
          <P>
            Redis comes from a compose file next to them. Save this as <Code>compose.yaml</Code> in <Code>shop</Code>:
          </P>
          <CodeFile name="shop/compose.yaml" code={compose} />
        </>
      ),
    },
    {
      id: "api",
      title: "The API, in Node",
      brings: ["api"],
      body: (
        <>
          <P>It takes orders, saves them in Redis and puts their numbers on a list for the worker.</P>
          <CodeFile name="shop/api/package.json" code={apiPackage} />
          <CodeFile name="shop/api/server.js" code={api} />
          <Commands lines={["cd api && npm install && cd .."]} label="Copy command" />
        </>
      ),
    },
    {
      id: "worker",
      title: "The worker, in Python",
      brings: ["worker"],
      body: (
        <>
          <P>
            It waits for a number on that list, packs the order and says so. Look at <Code>redis.ping()</Code>: if Redis isn't there, the worker ends with an
            error. That is why the order of the start matters.
          </P>
          <CodeFile name="shop/worker/requirements.txt" code={requirements} />
          <CodeFile name="shop/worker/main.py" code={worker} />
          <P>Give it a virtualenv. Auxin finds it by itself and uses it when it starts the worker.</P>
          <Commands lines={["cd worker", "python3 -m venv .venv", ".venv/bin/pip install -r requirements.txt", "cd .."]} />
          <P>
            On Windows, write <Code>py</Code> for <Code>python3</Code> and <Code>.venv/Scripts</Code> for <Code>.venv/bin</Code>.
          </P>
        </>
      ),
    },
    {
      id: "open",
      title: "Open the folder in Auxin",
      body: (
        <>
          <P>
            Choose <B>Open folder…</B> and pick <Code>shop</Code>. There is nothing to set up: the three services are in the sidebar, each with the command that
            Auxin found for it.
          </P>
          <DocTable
            head={["Service", "Starts with"]}
            rows={[
              [
                "shop",
                <>
                  <Code>docker compose up</Code>. It is the compose file, named after its folder.
                </>,
              ],
              ["api", <Code>npm run dev</Code>],
              [
                "worker",
                <>
                  <Code>python main.py</Code>, in its virtualenv
                </>,
              ],
            ]}
          />
        </>
      ),
    },
    {
      id: "group",
      title: "Put them in a group, in order",
      body: (
        <>
          <P>
            Press + next to <B>Groups</B> and name the group Shop. Under <B>Services</B>, add <Code>shop</Code>, then <Code>api</Code>, then <Code>worker</Code>
            .
          </P>
          <P>
            Now open <B>Start order</B>, the button with the numbered list, and choose <B>In order</B>. Each service has a <B>Ready when</B> of its own. Set
            them like this:
          </P>
          <DocTable
            head={["Service", "Ready when"]}
            rows={[
              [
                "shop",
                <>
                  <B>log says</B> <Code>Ready to accept connections</Code>. The container runs a moment before Redis answers.
                </>,
              ],
              [
                "api",
                <>
                  <B>automatic</B>. Auxin sees when it listens on its port.
                </>,
              ],
              [
                "worker",
                <>
                  <B>log says</B> <Code>waiting for orders</Code>. It has no port that could tell.
                </>,
              ],
            ]}
          />
          <P>
            More about these rules is in <A to="/docs/ready-when">Ready when</A>.
          </P>
        </>
      ),
    },
    {
      id: "start",
      title: "Press the button",
      body: (
        <>
          <P>
            Press <B>Start all</B>. The group says what it is waiting for, for example <B>Starting 1 of 3: waiting for shop</B>. The first time takes longer, as
            Docker has to fetch Redis. When everything runs, place an order from a terminal:
          </P>
          <Commands lines={[`curl localhost:4000/orders -H 'Content-Type: application/json' -d '{"item": "tea"}'`, "curl localhost:4000/orders/1"]} />
          <P>
            The second command says <Code>new</Code> at first, and <Code>packed</Code> a second later. Choose <B>Merged</B> at the top of the group to read both
            logs as one:
          </P>
          <CodeFile
            name="Merged"
            copy={false}
            code={`
api     order 1: tea
worker  packing order 1
worker  order 1 is packed
`}
          />
          <P>
            <B>Stop all</B> ends the three of them, the container too.
          </P>
        </>
      ),
    },
    {
      id: "terminal",
      title: "The same from a terminal",
      body: (
        <>
          <P>
            With the <A to="/docs/auxin-command">auxin command</A> installed, the group starts from there too. It comes back once everything is ready.
          </P>
          <Terminal
            command="auxin up Shop"
            prints={`
Starting 1 of 3: shop
  ✓ shop is ready
Starting 2 of 3: api
  ✓ api is ready
Starting 3 of 3: worker
  ✓ worker is ready
3 services are ready.
`}
          />
          <Note title="If something has port 4000">
            Then the start ends with <Code>Port 4000 is already in use by another program</Code>. Stop that program, or give <Code>api</Code> another{" "}
            <Code>PORT</Code> under <B>Environment variables</B> in its settings. A Redis of your own on 6379 has to be stopped too, or the shop may talk to
            that one.
          </Note>
        </>
      ),
    },
  ],
  places: [
    { id: "api", name: "api", about: "Node, port 4000", kind: "service", color: "#7aa2f7", at: [30, 17], label: "right" },
    { id: "redis", name: "redis", about: "the list of orders", kind: "service", color: "#f08a9b", at: [70, 50], label: "right" },
    { id: "worker", name: "worker", about: "Python", kind: "service", color: "#e0b46c", at: [30, 77], label: "left" },
  ],
  way: [
    [34, -6],
    { to: "api", prints: [{ who: "api", did: "order 1: tea" }] },
    { to: "redis" },
    { to: "worker", prints: [{ who: "worker", did: "packing order 1" }] },
    [52, 90],
    { to: "redis", prints: [{ who: "worker", did: "order 1 is packed" }] },
  ],
  send: "Watch an order go through",
};
