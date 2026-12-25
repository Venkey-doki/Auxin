import { A, B, Code, CodeFile, DocTable, List, P } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "files",
  name: "Files and privacy",
  title: "Files and privacy",
  lede: "Your flows are files in your project, everything else stays on your machine, and Auxin has no account and no cloud.",
  sections: [
    {
      id: "project",
      title: "In your project",
      body: (
        <>
          <P>
            Auxin keeps what belongs to the project in one folder, <Code>.auxin</Code>, in the folder you opened.
          </P>
          <DocTable
            first="wide"
            head={["In .auxin", "What it is", "In git"]}
            rows={[
              [<Code>flows/*.flow.json</Code>, "Your flows, one file each", "Yes"],
              [<Code>env/*.json</Code>, "Environments: variables, addresses, network rules", "Yes"],
              [<Code>env/*.secret.json</Code>, "Their secrets, as plain text", "No"],
              [<Code>topology.json</Code>, "What you changed on the map", "Yes"],
              [<Code>schema/flow-2.json</Code>, "Lets your editor check flow files", "Yes"],
              [<Code>runs/</Code>, "The last 30 runs of each flow, and what runs showed for the map", "No"],
            ]}
          />
          <P>
            Before it writes a secret or a run, Auxin adds these lines to the <Code>.gitignore</Code> of the folder you opened:
          </P>
          <CodeFile
            name=".gitignore"
            code={`
# Auxin: local secrets and run history
.auxin/env/*.secret.json
.auxin/runs/
`}
          />
          <P>
            If that folder isn't a git repo itself but only holds your repos, nothing in <Code>.auxin</Code> is shared until you make it one.
          </P>
        </>
      ),
      find: ".auxin folder commit share git gitignore",
    },
    {
      id: "machine",
      title: "On your machine",
      body: (
        <>
          <P>
            Your workspaces, groups, start commands and the variables you set for services are in one file, <Code>auxin.json</Code>, which isn't shared. It is
            plain text. You find it here:
          </P>
          <DocTable
            head={["System", "Folder"]}
            rows={[
              ["macOS", <Code>~/Library/Application Support/io.github.venkey-doki.auxin</Code>],
              ["Linux", <Code>~/.config/io.github.venkey-doki.auxin</Code>],
              ["Windows", <Code>%APPDATA%\io.github.venkey-doki.auxin</Code>],
            ]}
          />
          <P>Two more things are in the app's folders for data and temporary files:</P>
          <List
            items={[
              <>
                The small files that <B>Show steps while they run</B> loads into Node and Python services.
              </>,
              "Responses of more than 10 MB, in full, so that you can open them.",
            ]}
          />
          <P>
            The <Code>auxin</Code> command is in <Code>~/.local/bin</Code> if you installed it.
          </P>
        </>
      ),
      find: "settings config location auxin.json reset delete appdata application support",
    },
    {
      id: "memory",
      title: "Only in memory",
      body: (
        <List
          items={[
            "Logs: the last 10,000 lines of each service.",
            "Traces, with the prompts and answers in them.",
            "Values that requests extracted, such as a token from a login.",
          ]}
        />
      ),
      find: "logs spans prompts quit",
    },
    {
      id: "hidden",
      title: "What is hidden in saved runs",
      body: (
        <>
          <P>A run keeps its requests and responses, each body up to 64 KB, and the journey of each request. Before it is written, dots replace:</P>
          <List
            items={[
              "the values of the environment's secrets, wherever they appear, if they have at least 4 characters;",
              <>
                headers with credentials: <Code>Authorization</Code>, <Code>Proxy-Authorization</Code>, <Code>Cookie</Code>, <Code>Set-Cookie</Code>,{" "}
                <Code>X-Api-Key</Code>, <Code>X-Auth-Token</Code>;
              </>,
              <>
                JSON fields whose name says token, password, secret, session, API key or the like, such as <Code>accessToken</Code>;
              </>,
              "values you extracted under such a name.",
            ]}
          />
          <P>
            Anything else in a response is saved as it came, customer names included. Runs stay out of git, and you can delete <Code>.auxin/runs</Code> whenever
            you like.
          </P>
        </>
      ),
      find: "redact mask secrets personal data history",
    },
    {
      id: "network",
      title: "What goes over the network",
      body: (
        <>
          <P>Auxin makes no network calls of its own: no account, no statistics, no look for updates. What goes out is what you ask for:</P>
          <List
            items={[
              <>
                The requests of your flows, to the addresses in them. Each <A to="/docs/environments#network">environment</A> can limit those.
              </>,
              "Whatever your services do. They are your programs.",
              <>
                If you switch on <B>Also show this service's Langfuse traces in Auxin</B>, that service's requests to its own Langfuse pass through Auxin,
                unchanged.
              </>,
            ]}
          />
          <P>
            The trace receiver listens on <Code>127.0.0.1</Code>, so other machines can't reach it, and it refuses what a web page sends. The <Code>auxin</Code>{" "}
            command talks to the app through a socket on your machine.
          </P>
        </>
      ),
      find: "telemetry analytics offline cloud account phone home security",
    },
  ],
};
