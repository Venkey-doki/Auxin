import { Commands, DocTable, Note, P } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "start-in-order",
  name: "Start in order",
  title: "Start services in order",
  lede: "Give a group an order, and each service starts once those before it are ready.",
  intro: (
    <>
      <P>By default Auxin starts every service in a group at the same time. If some have to be up before others, open Start order and choose In order.</P>
      <P>
        A service counts as ready when its port is open. If Auxin doesn't know its port, it waits two seconds. You can pick another rule for each service under
        Ready when.
      </P>
    </>
  ),
  sections: [
    {
      id: "rules",
      title: "Rules you can pick",
      body: (
        <DocTable
          head={["Rule", "The service is ready when"]}
          rows={[
            ["Port open", "The service accepts connections on a port you name"],
            ["Log says", "A text appears in its log, such as listening"],
            ["Delay", "A number of seconds has passed"],
            ["Finished", "It ended without an error, for migrations and other one-off jobs"],
          ]}
        />
      ),
    },
    {
      id: "terminal",
      title: "The same from your terminal",
      body: (
        <>
          <Commands lines={["auxin up checkout", "auxin status", "auxin down"]} />
          <Note>If a service can't start, the ones after it wait, and the group says which one it's waiting for and why.</Note>
        </>
      ),
    },
  ],
};
