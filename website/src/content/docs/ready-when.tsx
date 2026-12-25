import { A, B, Code, CodeFile, DocTable, H3, Note, P } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "ready-when",
  name: "Ready when",
  title: "Say when a service is ready",
  lede: "A group that starts in order waits until each service is ready. Auxin can usually tell; where it can't, you name the sign.",
  intro: (
    <P>
      Set the rule under <B>Ready when</B>, in the group's <B>Start order</B> or in the service's <B>Command &amp; settings</B>. It is the same rule in both
      places.
    </P>
  ),
  sections: [
    {
      id: "rules",
      title: "The rules",
      body: (
        <DocTable
          head={["Ready when", "What it waits for", "Use it for"]}
          rows={[
            ["automatic", "The service listens on its port, or stays up for 2 seconds if no port is known", "Nearly everything"],
            ["port is open", "The service listens on the port you name", "A service that opens a port for metrics long before its own"],
            [
              "log says",
              <>
                Your text appears in its log, in upper or lower case, such as <Code>listening</Code>
              </>,
              "Workers, and services that need time after their port is open",
            ],
            ["time is up", "The seconds you give have passed", "Anything that gives no sign"],
            ["finished", "It ended without an error", "Migrations, seeds and other jobs"],
          ]}
        />
      ),
      find: "health check healthcheck wait for port worker migration delay",
    },
    {
      id: "automatic",
      title: "What automatic does",
      body: (
        <>
          <P>On macOS and Linux, Auxin asks the system which ports a service really listens on. A port that another program has never counts.</P>
          <DocTable
            first="even"
            head={["The service", "Is ready"]}
            rows={[
              ["Listens on the port it was told to use, or had last time", "At once"],
              [
                "Listens on another port that its log names",
                "At once if its own port is taken or not known, else after 10 seconds: the first one may be for metrics",
              ],
              ["Listens on nothing, and no port is known", "After 2 seconds"],
              ["Was refused its port", "Not until it listens somewhere. If it never does, the start fails after 60 seconds."],
              ["Ended without an error", "If it wasn't told to use a port, or left that port open"],
            ]}
          />
          <P>On Windows the system isn't asked. There an open port counts as the service's own if it was told to use it or its log names it.</P>
        </>
      ),
    },
    {
      id: "docker",
      title: "Docker and Compose",
      body: (
        <>
          <P>
            For <Code>docker compose up</Code>, Auxin asks Compose about the containers. The service is ready once one of them has been running for 2 seconds.
            If the command names services, such as <Code>docker compose up postgres redis</Code>, all of those have to run.
          </P>
          <P>
            For <Code>docker run -p 5433:5432</Code>, it waits for port 5433.
          </P>
          <H3>A database that needs a moment</H3>
          <P>
            A container that runs may not take connections yet. If your service then fails to connect, wait for the database's own words. For Postgres, with{" "}
            <Code>docker compose up</Code> and without <Code>-d</Code>, set <B>log says</B> to:
          </P>
          <CodeFile name="log says" code="database system is ready to accept connections" />
          <P>The first time, while it creates the database, Postgres prints this once too early.</P>
          <Note title="With -d there is no log">
            <Code>docker compose up -d</Code> ends as soon as the containers run, so Auxin sees nothing of what they print. <B>log says</B> can't work there.
          </Note>
        </>
      ),
      find: "docker compose container postgres accept connections podman",
    },
    {
      id: "odd",
      title: "When automatic isn't enough",
      body: (
        <DocTable
          first="even"
          head={["If", "Pick"]}
          rows={[
            ["A command starts a daemon and keeps running itself", <>log says, or time is up</>],
            ["A service opens its own port more than 10 seconds after another one", "port is open"],
            [
              <>
                Another program, such as dotenv, makes Compose use another project (<Code>COMPOSE_PROJECT_NAME</Code>)
              </>,
              "port is open. On automatic, each start would take 60 seconds, as Auxin asks about the wrong containers.",
            ],
            ["A command hides what Compose prints, into a file or through a filter", "time is up"],
            ["A job's log says that a port is in use, and that is fine", "finished"],
          ]}
        />
      ),
    },
    {
      id: "limits",
      title: "How long it waits",
      body: (
        <P>
          60 seconds for each service, except with <B>time is up</B>. A service that has been up for longer than that already counts as ready, unless its rule
          is <B>finished</B>. What happens when the time runs out is under <A to="/docs/start-in-order#fails">If a service can't start</A>.
        </P>
      ),
      find: "timeout",
    },
  ],
};
