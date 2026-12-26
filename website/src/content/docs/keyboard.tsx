import { B, DocTable, Keys, P } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "keyboard",
  name: "Keyboard shortcuts",
  title: "Keyboard shortcuts",
  lede: "Six shortcuts. One of them opens the command palette, which finds any service, flow or group by its name.",
  sections: [
    {
      id: "anywhere",
      title: "Anywhere",
      body: (
        <>
          <DocTable
            head={["Keys", "What they do"]}
            rows={[
              [<Keys>⌘K</Keys>, "Opens the command palette: open a service, flow or group, start or stop a service, run a flow"],
              [
                <>
                  <Keys>⌘1</Keys> to <Keys>⌘9</Keys>
                </>,
                "Open a service by its number",
              ],
              [<Keys>⌘0</Keys>, <B>Running now</B>],
              [<Keys>⌘B</Keys>, "Hides the sidebar, or shows it again"],
            ]}
          />
          <P>
            On Windows and Linux, press <Keys exact>Ctrl</Keys> where a Mac has <Keys exact>⌘</Keys>. This page shows the keys of the system you read it on.
          </P>
        </>
      ),
      find: "hotkeys cmd ctrl command palette",
    },
    {
      id: "palette",
      title: "In the command palette",
      body: (
        <>
          <DocTable
            head={["Keys", "What they do"]}
            rows={[
              [
                <>
                  <Keys exact>↑</Keys> <Keys exact>↓</Keys>
                </>,
                "Move through the list",
              ],
              [<Keys exact>Enter</Keys>, "Does what is marked"],
              [<Keys exact>Esc</Keys>, "Closes it"],
            ]}
          />
          <P>Type parts of words, in any order: “stop ord” finds the entry that stops orders-service.</P>
        </>
      ),
    },
    {
      id: "flow",
      title: "In a flow",
      body: (
        <DocTable
          head={["Keys", "What they do"]}
          rows={[
            [<Keys>⌘↵</Keys>, "Sends the open request"],
            [<Keys>⌘⇧↵</Keys>, "Runs the whole flow"],
            [<Keys exact>Enter</Keys>, "In the URL field, sends the request"],
          ]}
        />
      ),
      find: "send request run flow",
    },
    {
      id: "fields",
      title: "In fields and lists",
      body: (
        <DocTable
          head={["Keys", "What they do"]}
          rows={[
            [<Keys exact>Enter</Keys>, "Saves a start command, the name of a group or flow, or a Ready when rule"],
            [<Keys exact>Esc</Keys>, "Undoes that change, empties a log's filter, or closes an open trace"],
          ]}
        />
      ),
    },
  ],
};
