import { A, B, Code, DocTable, H3, Keys, List, Note, P, Steps } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "workspace",
  name: "Open your workspace",
  title: "Open your workspace",
  lede: "Open the folder that holds your repos, and Auxin lists every service in it, ready to start.",
  sections: [
    {
      id: "open",
      title: "Open a folder",
      body: (
        <>
          <Steps
            items={[
              {
                title: (
                  <>
                    Choose <B>Open folder…</B>
                  </>
                ),
                body: <P>It is on the first screen, and later in the menu at the top of the sidebar.</P>,
              },
              {
                title: "Pick the folder above your repos",
                body: (
                  <P>
                    For the sample shop that is <Code>~/code/shop</Code>, not <Code>~/code/shop/api-gateway</Code>. A monorepo works too: pick its root.
                  </P>
                ),
              },
              {
                title: "Look at Services in the sidebar",
                body: (
                  <P>
                    Each service has a mark for its state, a colour, and a start button. Open one to see its number and command. <Keys>⌘1</Keys> to{" "}
                    <Keys>⌘9</Keys> open the first nine.
                  </P>
                ),
              },
            ]}
          />
          <P>
            Auxin doesn't change your repos. In the folder you open it makes a folder called <Code>.auxin</Code>, where your flows will go.
          </P>
        </>
      ),
    },
    {
      id: "found",
      title: "What it recognises",
      body: (
        <>
          <P>These files make a folder a service. The start command is Auxin's suggestion, and you can change it.</P>
          <DocTable
            head={["File", "Start command"]}
            rows={[
              ["Procfile", <>The command of the first line. The other lines are offered too.</>],
              [
                "package.json",
                <>
                  The first of these scripts it has: <Code>dev</Code>, <Code>start:dev</Code>, <Code>develop</Code>, <Code>serve</Code>,{" "}
                  <Code>start:local</Code>, <Code>local</Code>, <Code>start</Code>, <Code>watch</Code>. Run with npm, pnpm, yarn or bun, whichever lock file is
                  there.
                </>,
              ],
              [
                "Makefile",
                <>
                  <Code>make</Code> and the first of these targets it has: <Code>dev</Code>, <Code>run</Code>, <Code>start</Code>, <Code>serve</Code>,{" "}
                  <Code>up</Code>, <Code>local</Code>
                </>,
              ],
              [
                "Python",
                <>
                  <Code>python manage.py runserver</Code> for Django, <Code>python main.py</Code> for a file that starts its own server,{" "}
                  <Code>uvicorn main:app --reload</Code> for FastAPI, <Code>streamlit run app.py</Code>
                </>,
              ],
              ["go.mod", <Code>go run .</Code>],
              ["Cargo.toml", <Code>cargo run</Code>],
              [
                "Maven, Gradle",
                <>
                  <Code>mvn spring-boot:run</Code> or <Code>gradle bootRun</Code>, with the wrapper if there is one
                </>,
              ],
              [
                "Rails",
                <>
                  <Code>bin/rails server</Code>, if there is a <Code>Gemfile</Code> and a <Code>config.ru</Code>
                </>,
              ],
              [
                "Compose",
                <>
                  <Code>docker compose up</Code>, for <Code>compose.yaml</Code> or <Code>docker-compose.yml</Code>
                </>,
              ],
            ]}
          />
          <P>
            If a folder has several of them, the one higher up in this table gives the command. The others stand beside it under{" "}
            <A to="/docs/fix-a-command">Command &amp; settings</A>. A Python virtualenv is found by its <Code>pyvenv.cfg</Code>, whatever its folder is called.
          </P>
        </>
      ),
      find: "detect npm pnpm yarn bun django flask fastapi uvicorn spring boot rust golang java ruby docker compose monorepo venv",
    },
    {
      id: "where",
      title: "Where it looks",
      body: (
        <>
          <List
            items={[
              "In the folder you open, in its subfolders, and one level below a subfolder that isn't a service itself.",
              <>
                Inside a service, in <Code>apps</Code>, <Code>services</Code>, <Code>packages</Code>, <Code>backend</Code> and <Code>servers</Code>.
              </>,
              <>
                If the folder you open has a <Code>package.json</Code>, a <Code>Makefile</Code> or the like itself, only in its direct subfolders and in those
                five. Add deeper ones, such as <Code>team/api</Code>, with <B>Add service folder</B>. A compose file alone changes nothing.
              </>,
            ]}
          />
          <H3>What it skips</H3>
          <List
            items={[
              <>
                Folders that begin with a dot, and those called <Code>node_modules</Code>, <Code>dist</Code>, <Code>build</Code>, <Code>target</Code>,{" "}
                <Code>out</Code>, <Code>coverage</Code>, <Code>vendor</Code>, <Code>venv</Code>, <Code>env</Code>, <Code>tmp</Code>, <Code>logs</Code>,{" "}
                <Code>results</Code> or <Code>data</Code>.
              </>,
              <>
                If the folder you open is a service itself: also subfolders with nothing to start, and those called <Code>docs</Code>, <Code>examples</Code>,{" "}
                <Code>samples</Code>, <Code>fixtures</Code>, <Code>tests</Code> or <Code>e2e</Code>.
              </>,
            ]}
          />
        </>
      ),
      find: "missing service not found not listed",
    },
    {
      id: "change",
      title: "Add, hide and rescan",
      body: (
        <List
          items={[
            <>
              <B>Add service folder</B>, the plus beside Services, adds a folder Auxin missed. It can be anywhere on your machine.
            </>,
            <>
              <B>Rescan folder</B>, the round arrow beside it, picks up new repos and changed scripts.
            </>,
            <>
              <B>Hide from list</B>, at the end of a service's settings, removes one you never run. The sidebar then says how many are hidden, and brings them
              back.
            </>,
          ]}
        />
      ),
    },
    {
      id: "several",
      title: "More than one workspace",
      body: (
        <>
          <P>
            Open as many folders as you like and switch at the top of the sidebar. Each keeps its own services, groups, flows and map. To take one off the list,
            point at it there and press <B>Forget</B>, the bin beside it. That deletes no files. The workspace that is open has no bin: switch to another one
            first.
          </P>
          <Note>
            Services go on running when you switch. <B>Stop all</B> at the bottom of the sidebar stops those of every workspace.
          </Note>
        </>
      ),
    },
  ],
};
