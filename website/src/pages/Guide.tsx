import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { cx } from "../components/ui";

/* The how-to, in the order a new user meets Auxin. Labels and shortcuts are the app's own. */

const K = ({ children }: { children: ReactNode }) => (
  <kbd className="rounded border border-line-strong bg-surface-2 px-1.5 py-px font-mono text-[0.82em] text-fg">{children}</kbd>
);
const C = ({ children }: { children: ReactNode }) => <code className="rounded bg-surface-2 px-1.5 py-px text-[0.86em] text-fg">{children}</code>;
const B = ({ children }: { children: ReactNode }) => <b className="font-semibold text-fg">{children}</b>;

const SECTIONS: { id: string; title: string; body: ReactNode }[] = [
  {
    id: "install",
    title: "Install it",
    body: (
      <>
        <p>
          Download Auxin for macOS, Windows or Linux from the <Link to="/download">download page</Link>, which also walks through the first launch. Auxin isn't
          signed by Apple or Microsoft yet, so macOS and Windows each ask once whether to open it.
        </p>
      </>
    ),
  },
  {
    id: "workspace",
    title: "Open your workspace",
    body: (
      <>
        <p>
          A workspace is one folder whose subfolders are your service repos, for example <C>~/code</C> holding <C>api-gateway</C>, <C>orders-service</C> and{" "}
          <C>pricing-model</C>. Choose <B>Open folder…</B> and pick it. If the folder itself can be started too, say with a compose file for the databases, it
          is listed next to them.
        </p>
        <p>
          Auxin reads every repo and lists the services it found in the sidebar, each with a status mark, its colour and a two-digit number. It reads
          package.json scripts, Procfiles, Python entry points and virtualenvs, go.mod, Cargo.toml, Maven and Gradle builds, compose files, and Makefiles with a
          target called <C>dev</C>, <C>run</C>, <C>start</C>, <C>serve</C>, <C>up</C> or <C>local</C>. A service it missed can be added with{" "}
          <B>Add service folder</B> (the <B>+</B> beside Services), and <B>Rescan folder</B> picks up new repos.
        </p>
        <p>You can open several workspaces and switch between them from the top of the sidebar.</p>
      </>
    ),
  },
  {
    id: "run",
    title: "Start services and read their logs",
    body: (
      <>
        <p>
          Press the start button on a service's row or its ticket. Its log prints beneath it as the service runs, and its stamp shows the state: <B>Starting</B>
          , <B>Running</B>, <B>Crashed</B>, <B>Exited</B> or <B>Stopped</B>. Errors in the log are highlighted, and you can search a log or follow its newest
          line.
        </p>
        <p>
          <B>Running now</B> (<K>⌘0</K>) shows every running service side by side. <B>Stop all</B> at the bottom of the sidebar stops everything, and so does
          quitting Auxin, along with what a service left running when it ended. Only daemons and containers that detach go on.
        </p>
      </>
    ),
  },
  {
    id: "commands",
    title: "Fix a command",
    body: (
      <>
        <p>
          Open a service and its <B>Command &amp; settings</B> tab. There you can replace the detected command (Auxin keeps the ones you write, under{" "}
          <B>Your saved commands</B>), change the working folder, add environment variables for this service only, and turn the virtualenv off for a Python
          service.
        </p>
      </>
    ),
  },
  {
    id: "groups",
    title: "Group services you run together",
    body: (
      <>
        <p>
          Create a group with the <B>+</B> beside Groups and add the services you usually run at once. A group shows its services' tickets and logs together,
          and <B>Start all</B> starts every one of them.
        </p>
        <p>
          If some have to be up before others, open <B>Start order</B> and choose <B>In order</B>. Each service then starts once those before it are ready: when
          its port is open, or by a rule you pick under <B>Ready when</B>, such as a text in its log. The group shows what it's waiting for, and why if a
          service can't start.
        </p>
      </>
    ),
  },
  {
    id: "keys",
    title: "Move around with the keyboard",
    body: (
      <ul>
        <li>
          <K>⌘K</K> jumps to any service, group or flow.
        </li>
        <li>
          <K>⌘1</K>–<K>⌘9</K> open a service by its number.
        </li>
        <li>
          <K>⌘0</K> opens Running now, and <K>⌘B</K> shows or hides the sidebar.
        </li>
        <li>
          In a flow, <K>⌘↵</K> sends the open request and <K>⌘⇧↵</K> runs the whole flow.
        </li>
        <li>
          On Windows and Linux, press <K>Ctrl</K> instead of <K>⌘</K>.
        </li>
      </ul>
    ),
  },
  {
    id: "flows",
    title: "Test a request across services with a flow",
    body: (
      <>
        <p>
          A flow is a list of HTTP requests that run in order. Create one with the <B>+</B> beside Flows. Each request has a method, URL, headers and a body
          (JSON, text, form or a file from your workspace).
        </p>
        <ul>
          <li>
            <B>Variables.</B> <C>{"{{api-gateway}}"}</C> is that service's address. <C>{"{{token}}"}</C> comes from the environment, or from an earlier request
            that extracted it.
          </li>
          <li>
            <B>Extract</B> a value from a response (<C>orderId → body.id</C>) for later requests to use.
          </li>
          <li>
            <B>Checks</B> assert on the status, the time, the body or a header. <B>Poll</B> re-sends a request until a condition holds, for jobs that finish
            later.
          </li>
          <li>
            <B>Retry</B> re-sends after errors, and says whether the flow stops or keeps going if the request still fails.
          </li>
          <li>
            <B>If</B> blocks run one of two lanes depending on the previous response; <B>Parallel</B> blocks send their requests at the same time.
          </li>
        </ul>
        <p>
          <B>Send</B> runs one request; <B>Run flow</B> runs them all and checks first that every variable will have a value. Each run is kept in the history
          (the last 30) with what each request led to and trends of how long it takes, and any run can be replayed.
        </p>
      </>
    ),
  },
  {
    id: "trace",
    title: "See where a request went",
    body: (
      <>
        <p>
          Every request a flow sends carries <C>X-Request-ID</C> and <C>traceparent</C> headers. After it runs, Auxin finds those ids in your services' logs and
          shows the path the request took, service by service, on the flow's map.
        </p>
        <p>
          For more than that, let your services send OpenTelemetry traces. Auxin runs a receiver on <C>127.0.0.1:4318</C> and starts every service that uses an
          OpenTelemetry SDK pointed at it, unless its <C>.env</C> names another address. <B>Send OpenTelemetry traces to Auxin</B> in a service's settings turns
          that on or off.
        </p>
        <p>
          The request's <B>Trace</B> tab then opens with its journey: a line for each thing it did, such as <C>stored user:42 in redis</C>, through queues and
          workers until the work goes quiet. Open a line for its spans and what the service logged at that time. All spans follow below as a waterfall, and
          measured times replace the approximate ones.
        </p>
        <ul>
          <li>
            <B>Steps that are still running.</B> A span is normally sent once it has ended. For a Node or Python service, switch on{" "}
            <B>Show steps while they run</B> to see them from the start.
          </li>
          <li>
            <B>Agents and models.</B> Model calls show their tokens, and their cost if the SDK reports it. Prompts and answers stay hidden until you open them.
          </li>
          <li>
            <B>Langfuse.</B> A service that uses its SDK has a switch for it in its settings. Without Langfuse keys, that is{" "}
            <B>Receive Langfuse traces in Auxin</B>, and you need no Langfuse server. With keys, it is <B>Also show this service's Langfuse traces in Auxin</B>,
            and they still go to your Langfuse. Both need the Python SDK 3 or later, or <C>@langfuse/otel</C> for JavaScript.
          </li>
          <li>
            <B>Traces</B> in the sidebar lists the latest 100 traces, also those no flow started, and says for each service whether its traces arrive.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: "map",
    title: "Map who calls whom",
    body: (
      <>
        <p>
          The <B>Map</B> draws your workspace's services, the databases, caches, queues and outside APIs they use, and the links between them. It finds them in
          compose files, <C>.env</C> files, Kubernetes and config files, and in the traffic and spans Auxin has seen. Keep the links that are right, remove the
          ones that aren't, and drag services to arrange them. Reading your code for links too is off until you switch on <B>Code scan</B>.
        </p>
      </>
    ),
  },
  {
    id: "envs",
    title: "Environments and secrets",
    body: (
      <>
        <p>
          Pick the environment in a flow's top bar (<C>local</C> to start with). Each one has variables, service addresses and network rules. Secret values go
          in a separate file that Auxin keeps out of git.
        </p>
      </>
    ),
  },
  {
    id: "terminal",
    title: "Use it from the terminal",
    body: (
      <>
        <p>
          The <C>auxin</C> command controls the open app. Pick <B>Install command line tool</B> in <K>⌘K</K> (<K>Ctrl+K</K> on Windows and Linux), or in the
          Auxin menu on macOS. It goes into <C>~/.local/bin</C>, and Auxin tells you if your terminal won't find it there.
        </p>
        <ul>
          <li>
            <C>auxin up checkout</C> starts a group in its order, or a single service, and waits until it's ready. <C>auxin down</C> stops everything Auxin
            started, in every workspace.
          </li>
          <li>
            <C>auxin status</C> shows what's running and on which port, and <C>auxin logs -f checkout</C> follows the logs.
          </li>
          <li>
            <C>auxin run -- npm run dev</C> runs a service in your own terminal. Auxin shows it as running and gets its OpenTelemetry traces; its log stays in
            your terminal.
          </li>
          <li>
            <C>auxin flow run checkout</C> runs a flow and prints how each request went. It exits with 0 if the flow passed, 1 if it failed and 2 if it couldn't
            run, so scripts can use it. With <C>--wait</C> it also waits for the work behind a queue, and fails if a worker did.
          </li>
        </ul>
        <p>
          <C>auxin help</C> lists the rest.
        </p>
      </>
    ),
  },
  {
    id: "files",
    title: "Where your work is saved",
    body: (
      <>
        <p>Inside the workspace, in a folder you can commit and share with your team:</p>
        <ul>
          <li>
            <C>.auxin/flows/</C>: flows, one file each
          </li>
          <li>
            <C>.auxin/env/</C>: environments; <C>*.secret.json</C> holds secrets and is added to <C>.gitignore</C>
          </li>
          <li>
            <C>.auxin/topology.json</C>: the map
          </li>
          <li>
            <C>.auxin/runs/</C>: run history, also kept out of git
          </li>
        </ul>
        <p>
          Your commands, groups and other settings are saved on this machine only, and spans are only kept in memory. Auxin has no account and makes no network
          calls of its own. If you switch it on for a service, that service's requests to its own Langfuse pass through Auxin.
        </p>
      </>
    ),
  },
  {
    id: "help",
    title: "When something's wrong",
    body: (
      <ul>
        <li>
          <B>macOS won't open Auxin.</B> Follow the first-launch steps on the <Link to="/download">download page</Link>.
        </li>
        <li>
          <B>A service isn't listed.</B> Use <B>Add service folder</B>, or <B>Rescan folder</B> after adding a repo. Auxin skips folders called <C>data</C>,{" "}
          <C>logs</C>, <C>build</C> and the like. When the workspace is a service itself, it also skips subfolders it has no command for and those called{" "}
          <C>docs</C>, <C>examples</C>, <C>tests</C> or similar.
        </li>
        <li>
          <B>A flow says a service's port isn't known.</B> Start the service once so Auxin sees its port, or set its address in the environment.
        </li>
        <li>
          <B>A request shows only log lines.</B> Open <B>Traces</B> and its <B>Services</B> tab: it says for each service whether its traces arrive, and what to
          do if they don't.
        </li>
        <li>
          <B>Anything else:</B> <a href="https://github.com/Venkey-doki/Auxin/issues">open an issue on GitHub</a>.
        </li>
      </ul>
    ),
  },
];

export function Guide() {
  const [active, setActive] = useState(SECTIONS[0].id);
  useEffect(() => {
    document.title = "Guide · Auxin";
    // The contents list follows the section being read: the last one whose top has passed under the nav.
    const update = () => {
      let current = SECTIONS[0].id;
      for (const s of SECTIONS) {
        const el = document.getElementById(s.id);
        if (el && el.getBoundingClientRect().top <= 140) current = s.id;
      }
      // The last sections are too short to reach the top; at the bottom of the page, the last one is being read.
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) current = SECTIONS[SECTIONS.length - 1].id;
      setActive(current);
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);

  return (
    <div className="grid gap-x-[clamp(24px,4vw,64px)] px-[clamp(16px,3vw,32px)] pt-[clamp(48px,7vw,96px)] pb-[clamp(56px,8vw,112px)] lg:grid-cols-[220px_minmax(0,1fr)]">
      <header className="lg:col-start-2">
        <h1 className="font-display text-[clamp(2.6rem,5.4vw,4.4rem)] leading-none font-extrabold tracking-[-0.04em]">How to use Auxin</h1>
        <p className="mt-3.5 max-w-[62ch] text-base leading-[1.6] text-fg-2">
          From opening your folder of repos to tracing a request through every service. Ten minutes to read; the app teaches the rest.
        </p>
      </header>

      <nav aria-label="Guide contents" className="row-start-2 mt-10 hidden lg:block">
        <ol className="sticky top-24 grid gap-0.5 border-l border-line">
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <a
                href={`#${s.id}`}
                aria-current={active === s.id ? "location" : undefined}
                className={cx(
                  "-ml-px block border-l-2 py-1.5 pl-3.5 text-[13.5px] leading-snug transition-colors",
                  active === s.id ? "border-paper font-semibold text-fg" : "border-transparent text-fg-3 hover:text-fg-2",
                )}
              >
                {s.title}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <div className="row-start-2 mt-10 max-w-[70ch] lg:col-start-2">
        {SECTIONS.map((s) => (
          <section
            key={s.id}
            id={s.id}
            aria-labelledby={`${s.id}-h`}
            className="border-t border-line py-9 text-[15.5px] leading-[1.7] text-fg-2 first:border-t-0 first:pt-0 [&_a]:text-fg [&_a]:underline [&_li]:mt-2 [&_p+p]:mt-3.5 [&_p+ul]:mt-3.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ul+p]:mt-3.5 [&_li::marker]:text-fg-3"
          >
            <h2 id={`${s.id}-h`} className="mb-3.5 text-[clamp(1.35rem,2.2vw,1.65rem)] leading-tight font-bold tracking-[-0.02em] text-fg">
              {s.title}
            </h2>
            {s.body}
          </section>
        ))}
      </div>
    </div>
  );
}
