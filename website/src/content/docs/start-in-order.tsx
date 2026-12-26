import { A, B, Code, DocTable, List, P, Terminal } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "start-in-order",
  name: "Start in order",
  title: "Start services in order",
  lede: "Give a group an order, and each service starts once those before it are ready.",
  sections: [
    {
      id: "order",
      title: "Give a group an order",
      body: (
        <>
          <P>
            Open the group, press <B>Start order</B> in the top bar and choose <B>In order</B>. Every service gets a number, and each number starts once
            everything above it is ready. <B>Together</B> takes the order away again.
          </P>
          <P>
            Drag a service to move it, or use the arrows on it. The bent arrow makes it start at the same time as the one before, so both have the same number.
            What doesn't depend on each other starts faster that way.
          </P>
        </>
      ),
      find: "stages sequence depends_on dependency",
    },
    {
      id: "example",
      title: "An order that works for most stacks",
      body: (
        <>
          <DocTable
            head={["Number", "Service", "Ready when"]}
            rows={[
              [
                "1",
                <>
                  <Code>infra</Code>, with <Code>docker compose up</Code>
                </>,
                <>
                  <B>automatic</B>: its containers run
                </>,
              ],
              [
                "2",
                <>
                  <Code>migrate</Code>, a job that ends
                </>,
                <B>finished</B>,
              ],
              [
                "3",
                <>
                  <Code>auth-service</Code> and <Code>orders-service</Code>, at the same time
                </>,
                <>
                  <B>automatic</B>: their ports are open
                </>,
              ],
              ["4", <Code>api-gateway</Code>, <B>automatic</B>],
            ]}
          />
          <P>
            Set <B>Ready when</B> right there, under each service. <A to="/docs/ready-when">Ready when</A> explains the rules.
          </P>
          <P>
            <A to="/examples/start-a-small-shop">Start a small shop with one button</A> does this step by step, with three small services to copy.
          </P>
        </>
      ),
      find: "migration database first",
    },
    {
      id: "fails",
      title: "If a service can't start",
      body: (
        <>
          <P>
            The start ends there, and Auxin says which service it was, why, and which ones it didn't start. What runs already keeps running. That happens if a
            service:
          </P>
          <List
            items={[
              "crashes or is stopped, also one that was ready before, while others are still waited for;",
              <>
                isn't ready within 60 seconds, unless its rule is <B>time is up</B>;
              </>,
              "was told to use a port that something else has.",
            ]}
          />
          <P>
            Fix it and press <B>Start the rest</B>.
          </P>
          <P>
            Sometimes Auxin only guessed a service's port, from its log or from last time. If that port never opens but the service runs, the start goes on
            after 60 seconds and tells you that this one may not be ready.
          </P>
        </>
      ),
      find: "timeout stuck waiting 60 seconds failed",
    },
    {
      id: "terminal",
      title: "The same from your terminal",
      body: (
        <>
          <P>
            <Code>auxin up</Code> starts a group in its order and returns once everything is ready.
          </P>
          <Terminal
            command="auxin up checkout"
            prints={`
Starting 1 of 3: infra
  ✓ infra is ready
Starting 2 of 3: auth-service, orders-service
  ✓ auth-service is ready
  ✓ orders-service is ready
Starting 3 of 3: api-gateway
  ✓ api-gateway is ready
4 services are ready.
`}
          />
          <P>If one can't start, it exits with 1 and says why:</P>
          <Terminal
            command="auxin up checkout"
            prints={`
Starting 1 of 3: infra
  ✓ infra is ready
Starting 2 of 3: auth-service, orders-service
error: orders-service didn't start: Port 4020 is already in use by another program
Not started: api-gateway
`}
          />
        </>
      ),
    },
  ],
};
