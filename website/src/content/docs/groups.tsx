import { A, B, Code, Commands, DocTable, List, Note, P, Steps } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "groups",
  name: "Groups",
  title: "Run services together",
  lede: "Save the services you run together. One button starts them all, and their logs stand side by side.",
  sections: [
    {
      id: "make",
      title: "Make a group",
      body: (
        <Steps
          items={[
            {
              title: (
                <>
                  Press the plus beside <B>Groups</B>
                </>
              ),
              body: <P>It is in the sidebar. A new, empty group opens.</P>,
            },
            {
              title: "Name it and pick the services",
              body: (
                <P>
                  Click the name to change it. Tick the services you want; <B>Services</B> in the top bar opens the same list later.
                </P>
              ),
            },
            {
              title: (
                <>
                  Press <B>Start all</B>
                </>
              ),
              body: (
                <P>
                  All of them start at the same moment. If some have to be up before others, give the group an <A to="/docs/start-in-order">order</A>.
                </P>
              ),
            },
          ]}
        />
      ),
      find: "create new group",
    },
    {
      id: "start",
      title: "Start and stop it",
      body: (
        <>
          <P>
            While a group starts, a line under the title says how far it is, such as <Code>Starting 2 of 3: waiting for orders-service</Code>.
          </P>
          <DocTable
            head={["Button", "What it does"]}
            rows={[
              ["Start all", "Starts the services that aren't running. One that runs already is left as it is."],
              ["Start the rest", "Appears when only some of them run, for example after one crashed"],
              ["Cancel", "Starts nothing more. What has started keeps running."],
              ["Stop all", "Stops the services of this group"],
            ]}
          />
        </>
      ),
    },
    {
      id: "layouts",
      title: "Watch the logs",
      body: (
        <>
          <DocTable
            head={["Layout", "Shows"]}
            rows={[
              ["Columns", "One column per service, with its ticket on top"],
              ["Grid", "The same, two in a row"],
              ["Merged", "All lines in one stream, each with its service's name and colour"],
            ]}
          />
          <P>
            Point at a ticket for two more buttons: <B>Focus this log</B> gives one service all the room, and <B>Remove from this view</B> takes it out of the
            group. If the tickets don't fit in the window, a strip above them shows the state of each, so you still see a crash.
          </P>
        </>
      ),
      find: "side by side split columns grid merged",
    },
    {
      id: "terminal",
      title: "From your terminal",
      body: (
        <Commands
          lines={[
            "auxin up checkout         # start the group and wait until it's ready",
            "auxin logs -f checkout    # follow its logs in one stream",
            "auxin down checkout       # stop it",
          ]}
        />
      ),
    },
    {
      id: "know",
      title: "Good to know",
      body: (
        <>
          <List items={["A service can be in several groups.", "Deleting a group neither stops nor changes its services."]} />
          <Note>Groups are saved on your machine, not in the project. A teammate who opens the same folder makes their own.</Note>
        </>
      ),
      find: "share team delete",
    },
  ],
};
