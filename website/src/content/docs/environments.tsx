import { A, B, Code, CodeFile, DocTable, H3, List, Note, P } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "environments",
  name: "Variables and secrets",
  title: "Variables, environments and secrets",
  lede: "Write names in your requests, and keep the addresses, values and secrets behind them apart for each environment.",
  sections: [
    {
      id: "names",
      title: "Names you can write",
      body: (
        <>
          <P>
            Anything in double braces is replaced when a request is sent, in the URL, in headers and in the body. If the same name is in several places, the
            first in this table counts.
          </P>
          <DocTable
            head={["From", "Example", "Value"]}
            rows={[
              ["Earlier requests", <Code>{"{{orderId}}"}</Code>, "What a request extracted from its response"],
              ["Secrets", <Code>{"{{token}}"}</Code>, "From the environment's secret file"],
              ["Variables", <Code>{"{{region}}"}</Code>, "From the environment"],
              [
                "Services",
                <Code>{"{{api-gateway}}"}</Code>,
                <>
                  The service's address, <Code>http://localhost</Code> and its port, unless the environment has another
                </>,
              ],
              [
                "Built in",
                <>
                  <Code>{"{{$uuid}}"}</Code> <Code>{"{{$timestamp}}"}</Code> <Code>{"{{$isoDate}}"}</Code> <Code>{"{{$randomInt}}"}</Code>
                </>,
                "A new id, the time in seconds since 1970, the time as text, a number from 0 to 999",
              ],
            ]}
          />
          <P>A name without a value stops the request before it is sent, and Auxin tells you which name it was.</P>
        </>
      ),
      find: "env vars placeholder braces template base url",
    },
    {
      id: "environments",
      title: "Environments",
      body: (
        <>
          <P>
            Pick one in a flow's top bar. The first flow of a workspace makes <Code>local</Code>. The <B>Environment</B> button beside the list opens a panel
            where <B>New</B> adds another, such as <Code>staging</Code>.
          </P>
          <DocTable
            head={["In the panel", "What it holds"]}
            rows={[
              ["Variables", "Names and values you share with your team"],
              ["Secrets", "Tokens and keys, in a file of their own"],
              ["Service URLs", "Where each service is in this environment. Empty means on this machine, on its own port."],
              ["Network", "Which addresses requests may go to"],
              ["TLS", "Whether to accept self-signed certificates"],
            ]}
          />
          <P>
            To run a flow once somewhere else without switching, use the arrow beside <B>Run flow</B>, or <Code>auxin flow run Checkout --env staging</Code>.
          </P>
        </>
      ),
      find: "local staging production switch self-signed certificate tls https",
    },
    {
      id: "files",
      title: "The files",
      body: (
        <>
          <CodeFile
            name=".auxin/env/staging.json"
            code={`
{
  "vars": { "region": "eu-west" },
  "baseUrls": { "api-gateway": "https://api.staging.example.com" },
  "network": { "allowPrivate": false, "allowHosts": ["*.staging.example.com"] }
}
`}
          />
          <CodeFile
            name=".auxin/env/staging.secret.json"
            code={`
{
  "vars": { "token": "paste-your-token-here" }
}
`}
          />
          <P>The second file only exists once there is a secret in it.</P>
        </>
      ),
      find: "json format",
    },
    {
      id: "secrets",
      title: "What happens to secrets",
      body: (
        <>
          <List
            items={[
              <>
                Before Auxin writes a secret, it adds <Code>.auxin/env/*.secret.json</Code> to the <Code>.gitignore</Code> of your workspace.
              </>,
              <>
                In requests on screen, in saved runs and in <Code>auxin flow run --json</Code> their values are replaced by dots.
              </>,
              <>
                A value extracted under a name such as <Code>accessToken</Code> or <Code>sessionId</Code> is treated like a secret too.
              </>,
            ]}
          />
          <Note>
            The secret file is plain text on your disk, like a <Code>.env</Code> file. Give a teammate the names of the secrets, and let them fill in their own
            values.
          </Note>
        </>
      ),
      find: "password token api key gitignore credentials",
    },
    {
      id: "network",
      title: "Keep requests where they belong",
      body: (
        <>
          <P>
            A flow file can come from somebody else's repo, so each environment can limit where its requests go. Auxin checks the address it connects to, and
            every redirect.
          </P>
          <DocTable
            first="wide"
            head={["Setting", "What it does"]}
            rows={[
              ["Allow localhost and private addresses", "On at first. Turn it off for an environment that should only reach public hosts."],
              [
                "Allowed public hosts",
                <>
                  Only these, one per line. <Code>*.example.com</Code> covers all subdomains. Empty allows any.
                </>,
              ],
            ]}
          />
          <P>
            Addresses where cloud servers keep their credentials, such as <Code>169.254.169.254</Code>, are always blocked.
          </P>
        </>
      ),
      find: "firewall ssrf blocked by the network rules metadata",
    },
    {
      id: "trouble",
      title: "When a value is missing",
      body: (
        <>
          <H3>A service's port isn't known</H3>
          <P>
            Start the service once and Auxin remembers its port. Or write its address under <B>Service URLs</B>.
          </P>
          <H3>An environment can't be read</H3>
          <P>
            Usually a merge conflict in its file. Auxin says so and saves nothing over it until you have fixed the file. The same goes for flows and{" "}
            <A to="/docs/map#share">the map</A>.
          </P>
        </>
      ),
      find: "port unknown merge conflict",
    },
  ],
};
