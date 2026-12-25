import { A, B, Code, DocTable, List, Note, P } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "fix-a-command",
  name: "Fix a command",
  title: "Fix a command",
  lede: "Change what Auxin runs for a service, and the folder and variables it runs with.",
  intro: (
    <P>
      Open the service and choose <B>Command &amp; settings</B>. It is all saved on your machine, not in the repo: the command when you press <B>Save</B>, a
      name, folder or variable as soon as you leave its field. A new command, folder or variable applies the next time the service starts; if it is running,{" "}
      <B>Restart now</B> appears.
    </P>
  ),
  sections: [
    {
      id: "command",
      title: "Pick or write the command",
      body: (
        <>
          <P>
            Write it into <B>Start command</B> and press <B>Save</B>. Below the field, <B>Detected in this folder</B> lists what Auxin found, and{" "}
            <B>Your saved commands</B> what you wrote before. Click one to use it.
          </P>
          <DocTable
            first="wide"
            head={["You want", "Write"]}
            rows={[
              [
                "Another port",
                <>
                  <Code>PORT=4001 npm run dev</Code>. On Windows, add <Code>PORT</Code> as a variable instead.
                </>,
              ],
              ["Two commands", <Code>npm run migrate && npm run dev</Code>],
              ["One app of a repo", <Code>pnpm --filter web dev</Code>],
              ["Only the databases", <Code>docker compose up postgres redis</Code>],
            ]}
          />
        </>
      ),
      find: "change start command custom script pipe chain",
    },
    {
      id: "shell",
      title: "How it runs",
      body: (
        <>
          <P>
            Auxin hands the command to your shell (<Code>cmd</Code> on Windows), in the service's folder, with the variables of your login shell. So tools from
            nvm, pyenv and the like are found.
          </P>
          <List
            items={[
              <>
                Those variables are read once, when Auxin starts. After a change to <Code>.zshrc</Code> or <Code>.bashrc</Code>, quit Auxin and open it again.
              </>,
              "Aliases and functions of your shell aren't there. Write the command they stand for.",
              <>
                Programs are told to print colours and not to hold back output: <Code>FORCE_COLOR=1</Code>, <Code>PYTHONUNBUFFERED=1</Code>.
              </>,
            ]}
          />
        </>
      ),
      find: "command not found nvm pyenv path zshrc bashrc alias login shell node version",
    },
    {
      id: "variables",
      title: "Environment variables",
      body: (
        <>
          <P>
            <B>Add variable</B> under <B>Environment variables</B> sets one for this service only. It wins over your shell.
          </P>
          <P>
            Auxin doesn't load <Code>.env</Code> files into a service; the service does that itself, as in your terminal. Most libraries leave a variable alone
            that is set already, so a value you set in Auxin also wins over the one in <Code>.env</Code>.
          </P>
          <Note>These values are saved as plain text in Auxin's settings file on your machine.</Note>
        </>
      ),
      find: "env vars dotenv .env",
    },
    {
      id: "folder",
      title: "Working folder and virtualenv",
      body: (
        <List
          items={[
            <>
              <B>Working folder</B> is where the command runs. Leave it empty for the service's own folder, or write a full path.
            </>,
            <>
              <B>Use Python virtualenv</B> shows if Auxin found one. When on, <Code>python</Code> and the programs installed in it are used first, so you don't
              need <Code>source .venv/bin/activate</Code>.
            </>,
          ]}
        />
      ),
      find: "venv cwd directory activate poetry uv",
    },
    {
      id: "name",
      title: "Name and colour",
      body: (
        <P>
          <B>Display name</B> is what the service is called everywhere: in the sidebar, in flows as <Code>{"{{orders-service}}"}</Code> and after{" "}
          <Code>auxin up</Code>. Without one it is the folder's name. <B>Colour in merged logs</B> is the thin line that marks its rows.
        </P>
      ),
      find: "rename color",
    },
    {
      id: "rest",
      title: "The other settings",
      body: (
        <>
          <List
            items={[
              <>
                <B>When it's ready</B> tells a group when to go on: <A to="/docs/ready-when">Ready when</A>.
              </>,
              <>
                <B>Send OpenTelemetry traces to Auxin</B>: <A to="/docs/opentelemetry">OpenTelemetry</A>.
              </>,
              <>
                <B>Show steps while they run</B>, for Node and Python: <A to="/docs/trace#running">See where a request went</A>.
              </>,
              <>
                The Langfuse switches, for services that use its SDK: <A to="/docs/agents-and-models#langfuse">Agents and models</A>.
              </>,
            ]}
          />
          <P>
            <B>Reset to detected</B> at the end undoes all of them. Your saved commands stay.
          </P>
        </>
      ),
    },
  ],
};
