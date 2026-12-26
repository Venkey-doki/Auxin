import { A, B, Code, CodeFile, DocTable, H3, List, Note, P } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "map",
  name: "The map",
  title: "See which service calls which",
  lede: "The map draws your services, the databases, caches, queues and outside APIs they use, and says where it learned each link.",
  sections: [
    {
      id: "sources",
      title: "Where it comes from",
      body: (
        <>
          <P>
            Open <B>Map</B> in the sidebar. Auxin reads the project's files once, when you open the workspace. After you change one of them, press{" "}
            <B>Scan the project again</B>.
          </P>
          <DocTable
            head={["Source", "What it tells"]}
            rows={[
              [
                "Compose files",
                <>
                  Services, images, published ports, <Code>depends_on</Code> and addresses in <Code>environment</Code>
                </>,
              ],
              [
                ".env files",
                <>
                  Addresses of databases, caches, queues, brokers and outside APIs, such as <Code>postgres://</Code> or <Code>https://api.stripe.com</Code>
                </>,
              ],
              ["Kubernetes", "Services and the names they use for each other. Helm templates are skipped."],
              [
                "Config files",
                <>
                  The same addresses in <Code>application.yml</Code>, <Code>appsettings.json</Code>, <Code>settings.py</Code> and the like. Parts for production
                  or tests are left out.
                </>,
              ],
              ["Runs and traces", "Which service really called which, and what each one stored things in"],
              ["Open connections", "Seen while a flow runs, on macOS and Linux"],
              ["Source code", "Only if you allow it, see below"],
            ]}
          />
          <P>
            For databases, caches, queues and outside APIs, only whole addresses are read. A host and a port in two settings, such as{" "}
            <Code>spring.data.redis.host</Code> and <Code>spring.data.redis.port</Code>, tell the map nothing. For your own services such a pair does count if
            it is in a <Code>.env</Code> file: <Code>ORDERS_HOST</Code> and <Code>ORDERS_PORT</Code>, for example.
          </P>
          <P>Passwords in addresses are hidden before anything is shown.</P>
        </>
      ),
      find: "topology architecture diagram docker-compose kubernetes k8s env config dependencies",
    },
    {
      id: "links",
      title: "What a link means",
      body: (
        <>
          <P>Click a link to see every place it was found: the file and line, the request, or the connection.</P>
          <DocTable
            head={["Drawn", "Meaning"]}
            rows={[
              ["Solid", "Declared in a compose file, seen while your services ran, or kept by you"],
              ["Dashed", "Inferred from an address in a file"],
            ]}
          />
          <P>What was only seen while running goes away if it isn't seen again for 7 days.</P>
        </>
      ),
      find: "solid dashed inferred declared observed evidence",
    },
    {
      id: "edit",
      title: "Make it yours",
      body: (
        <>
          <List
            items={[
              <>
                <B>Keep link</B> keeps a link even if the files stop mentioning it.
              </>,
              <>
                <B>Remove</B> takes a link away, and the bin in the list takes away a database or an API. Scanning again won't bring them back. The list has{" "}
                <B>Bring back</B> for that.
              </>,
              <>
                <B>Node</B> adds something no file mentions, such as an outside API. <B>Link</B> connects two of them.
              </>,
              <>
                Drag anything to move it. <B>Auto-arrange</B> lays everything out again.
              </>,
            ]}
          />
        </>
      ),
      find: "add node remove hide layout",
    },
    {
      id: "code",
      title: "Reading your source code",
      body: (
        <P>
          Press <B>Code scan off</B> in the top bar and switch on <B>Read source code too</B>. Auxin then also looks for addresses of your other services in
          each service's source files. Nothing leaves your machine. The choice is saved on this machine only, so opening a project never makes Auxin read a
          teammate's code without asking them.
        </P>
      ),
      find: "code scan static analysis",
    },
    {
      id: "share",
      title: "Share it with your team",
      body: (
        <>
          <P>What you added, kept, removed and moved is one file in the workspace. Commit it, and everybody sees the same map.</P>
          <CodeFile
            name=".auxin/topology.json"
            code={`
{
  "version": 1,
  "nodes": [
    { "key": "stripe", "kind": "external", "label": "Stripe", "endpoint": "api.stripe.com" }
  ],
  "edges": [{ "from": "api-gateway", "to": "postgres", "kind": "database" }],
  "removed": ["api-gateway→auth-service"],
  "positions": { "postgres": { "x": 320, "y": 40 } }
}
`}
          />
          <P>If git leaves a conflict in it, the Map screen says that it can't be read and saves nothing until you have fixed it.</P>
        </>
      ),
      find: "git commit topology.json merge conflict",
    },
    {
      id: "same",
      title: "If a server shows up twice",
      body: (
        <>
          <P>
            One Postgres can have several names: <Code>localhost:5432</Code> in a <Code>.env</Code> file, <Code>postgres</Code> in compose. Auxin brings them
            together by address and container name. If it can't tell, it shows two, as hiding one would be worse.
          </P>
          <H3>What to do</H3>
          <P>
            Publish the port in the compose file, so the address is known. Or remove both and add one yourself with <B>Node</B>, with the same address and port.
          </P>
          <Note>
            Each queue of a cloud service, such as SQS, is a node of its own. A broker such as RabbitMQ or Kafka is one, whatever its queues are called.
          </Note>
        </>
      ),
      find: "duplicate database twice localhost",
    },
    {
      id: "flows",
      title: "On a flow",
      body: (
        <P>
          Every flow shows a part of this map: its own services, and what the open request used. See <A to="/docs/flows#services">Flows</A>.
        </P>
      ),
    },
  ],
};
