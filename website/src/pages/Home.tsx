import { ArrowRight, BookOpen, Check, Copy, Download, ExternalLink, Play, Square, Star } from "lucide-react";
import { motion, useInView, useReducedMotion, useScroll, useTransform } from "motion/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { EASE, Ident, Rail, Stamp, TicketButton, cx, type State } from "../components/ui";
import { OS_NAME, REPO_URL, SOURCE_COMMANDS, detectOS, downloadsFor, formatSize, useRelease, type OS, type ReleaseState } from "../lib/release";

export function Home() {
  return (
    <>
      <Pass />
      <Uses />
      <HowTo />
      <Trace />
      <Local />
      <Close />
    </>
  );
}

/* ---------------- the pass: Auxin's own ticket beside the live stack ---------------- */

type Line = { kind: "c" | "cmd" | "step" | "warn"; text: string; n?: number };

function installLines(rel: ReleaseState, os: OS | null): Line[] {
  if (rel === undefined) return [{ kind: "c", text: "# checking GitHub for the latest release…" }];
  const file = rel && os ? downloadsFor(os, rel.assets)[0] : undefined;
  if (!rel || !file || !os)
    return [
      { kind: "c", text: rel ? `# Auxin ${rel.version}: pick your file on the download page` : "# no release published yet. Build it from source" },
      ...(rel ? [] : [{ kind: "c" as const, text: "# (needs Rust and Node 22.12+):" }, ...SOURCE_COMMANDS.map((text) => ({ kind: "cmd" as const, text }))]),
    ];
  const head: Line = { kind: "c", text: `# Auxin ${rel.version} for ${OS_NAME[os]}, ${file.label} (${formatSize(file.asset.size)})` };
  if (os === "mac")
    return [
      head,
      { kind: "step", n: 1, text: `open ${file.asset.name}, drag Auxin to Applications` },
      { kind: "step", n: 2, text: "first launch: macOS blocks apps from unregistered developers" },
      { kind: "warn", text: "   System Settings → Privacy & Security → Open Anyway" },
    ];
  if (os === "windows")
    return [head, { kind: "step", n: 1, text: `run ${file.asset.name}` }, { kind: "step", n: 2, text: "if SmartScreen warns: More info → Run anyway" }];
  return [head, { kind: "cmd", text: `chmod +x ${file.asset.name}` }, { kind: "cmd", text: `./${file.asset.name}` }];
}

function Pass() {
  const reduce = useReducedMotion();
  const rel = useRelease();
  const os = useMemo(() => detectOS(), []);
  const file = rel && os ? downloadsFor(os, rel.assets)[0] : undefined;
  const stamp: { state: State; text: string } =
    rel === undefined ? { state: "starting", text: "Checking" } : rel ? { state: "running", text: "Ready" } : { state: "stopped", text: "Unreleased" };
  const lines = installLines(rel, os);
  const t = (delay: number, duration = 0.6) => ({ duration: reduce ? 0 : duration, delay: reduce ? 0 : delay, ease: EASE });

  return (
    <section aria-labelledby="offer" className="bg-line">
      <Rail clips={["left-[clamp(20px,2.6vw,36px)]", "max-lg:hidden left-[calc(max(360px,36%)+28px)]"]} draw={!reduce} />
      <div className="grid gap-px lg:min-h-[calc(100svh-78px)] lg:grid-cols-[minmax(360px,36%)_minmax(0,1fr)]">
        {/* On phones the column dissolves so the demo comes right after the ticket's Start control. */}
        <div className="contents lg:flex lg:min-w-0 lg:flex-col lg:bg-rail">
          {/* The ticket prints down from the rail. */}
          <motion.article
            className="on-paper order-1 bg-paper px-[clamp(20px,2.6vw,36px)] pt-[clamp(20px,2.4vw,32px)] text-ink lg:order-none"
            initial={reduce ? false : { clipPath: "inset(0 0 100% 0)", y: -10 }}
            animate={{ clipPath: "inset(0 0 0% 0)", y: 0 }}
            transition={t(0.25, 0.75)}
          >
            <div className="flex h-6 items-center gap-2.5">
              <Ident color="#7aa2f7" className="h-[18px]" />
              <span className="font-mono text-[13px] font-semibold text-ink-2 tabular-nums">00</span>
              <span className="font-mono text-xs text-ink-2">~/code/auxin</span>
              <span className="flex-1" />
              <Stamp state={stamp.state}>{stamp.text}</Stamp>
            </div>
            <h1 id="offer" className="mt-[clamp(14px,2vw,22px)] font-display text-[clamp(3.6rem,6.8vw,6rem)] leading-[0.9] font-extrabold tracking-[-0.04em]">
              Auxin
            </h1>
            <p className="mt-3.5 max-w-[22ch] text-[clamp(1.35rem,2.1vw,1.75rem)] leading-[1.18] font-bold tracking-[-0.025em] text-balance">
              Run your local microservices from one window.
            </p>
            <p className="mt-3 max-w-[52ch] text-[15px] leading-[1.55] text-ink-2">
              Point it at the folder that holds your service repos. Auxin finds the services, starts them with one click, prints every log side by side, and
              traces a request across all of them.
            </p>
            <p className="mt-4 font-mono text-xs text-ink-2">
              {rel ? `v${rel.version}` : rel === null ? "no release yet" : "…"} · {os ? `you're on ${OS_NAME[os]}` : "macOS, Windows, Linux"} · free, runs
              locally
            </p>
            <div className="mt-[18px] flex flex-wrap gap-1.5">
              {file && os ? (
                <TicketButton variant="go" href={file.asset.url}>
                  <Download /> Download for {OS_NAME[os]}
                </TicketButton>
              ) : (
                <TicketButton variant="go" to={rel === null ? "/download#source" : "/download"}>
                  <Download /> {rel === null ? "Build from source" : "Download"}
                </TicketButton>
              )}
              <TicketButton variant="line" href={REPO_URL}>
                <Star /> Star on GitHub
              </TicketButton>
              <TicketButton to="/guide">
                <BookOpen /> Read the guide
              </TicketButton>
            </div>
            <DemoControl />
          </motion.article>

          <section aria-labelledby="install-h" className="order-3 flex flex-1 flex-col bg-rail lg:order-none">
            <div className="flex min-h-11 items-center justify-between gap-3 border-b border-line bg-surface px-4">
              <h2 id="install-h" className="label">
                Install{os ? ` · ${OS_NAME[os]}` : ""}
              </h2>
              <span className="flex items-center gap-3">
                {lines.some((l) => l.kind === "cmd") && <CopyLines lines={lines.filter((l) => l.kind === "cmd").map((l) => l.text)} />}
                <Link to="/download" className="text-[12.5px] whitespace-nowrap text-fg-2 hover:text-fg hover:underline">
                  All downloads
                </Link>
              </span>
            </div>
            <pre className="flex-1 px-4 pt-3.5 pb-5 text-[12.5px] leading-5">
              {lines.map((l, i) => (
                <motion.span
                  key={`${rel === undefined}-${i}-${l.text}`}
                  className={cx(
                    "block whitespace-pre-wrap [overflow-wrap:anywhere]",
                    l.kind === "c" ? "text-fg-3" : l.kind === "warn" ? "font-semibold text-paper" : "text-fg",
                  )}
                  initial={reduce ? false : { opacity: 0, x: -6 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={t(0.9 + i * 0.07, 0.35)}
                >
                  {l.kind === "cmd" && <span className="mr-2 text-ok select-none">$</span>}
                  {l.kind === "step" && <span className="mr-2 text-ok select-none">{l.n}</span>}
                  {l.text}
                </motion.span>
              ))}
            </pre>
          </section>
        </div>

        <motion.div
          className="order-2 flex min-w-0 flex-col bg-rail lg:order-none"
          initial={reduce ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={t(0.55, 0.6)}
        >
          <div className="flex min-h-11 items-center justify-between gap-3 border-b border-line bg-surface px-4">
            <span className="label">Live demo · sample services, running in your browser</span>
            <a
              href="/demo/index.html"
              target="_blank"
              rel="noopener"
              className="flex items-center gap-1.5 text-[12.5px] whitespace-nowrap text-fg-2 hover:text-fg hover:underline"
            >
              Open the whole app <ExternalLink className="size-3" />
            </a>
          </div>
          <iframe
            id="demo-frame"
            src="/demo/index.html?embed"
            title="Live demo of Auxin running a sample stack"
            className="min-h-[460px] w-full flex-1 border-0 bg-bg lg:min-h-[540px]"
          />
        </motion.div>
      </div>
    </section>
  );
}

/**
 * One control drives the whole page: it starts or stops every lane of the embedded demo.
 * The demo also starts itself once when it first comes into view, so the proof is alive
 * before anyone clicks; after the visitor stops it, it stays stopped.
 */
function DemoControl() {
  const [status, setStatus] = useState<{ running: number; total: number } | null>(null);
  const touched = useRef(false);
  const autoStarted = useRef(false);
  const ready = status !== null;
  useEffect(() => {
    const frame = document.getElementById("demo-frame");
    if (!ready || !frame) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting || touched.current || autoStarted.current) return;
        autoStarted.current = true;
        (frame as HTMLIFrameElement).contentWindow?.postMessage({ type: "auxin-demo", action: "start" }, location.origin);
      },
      { threshold: 0.4 },
    );
    io.observe(frame);
    return () => io.disconnect();
  }, [ready]);
  useEffect(() => {
    const frame = () => document.getElementById("demo-frame") as HTMLIFrameElement | null;
    const onMessage = (e: MessageEvent<{ type?: string; running: number; total: number }>) => {
      if (e.origin !== location.origin || e.source !== frame()?.contentWindow || e.data?.type !== "auxin-demo") return;
      setStatus({ running: e.data.running, total: e.data.total });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  const running = status?.running ?? 0;
  const send = () => {
    touched.current = true;
    (document.getElementById("demo-frame") as HTMLIFrameElement | null)?.contentWindow?.postMessage(
      { type: "auxin-demo", action: running ? "stop" : "start" },
      location.origin,
    );
  };
  return (
    <div className="-mx-[clamp(20px,2.6vw,36px)] mt-[22px] flex flex-wrap items-center gap-x-3.5 gap-y-2.5 border-t border-paper-line bg-paper-2 px-[clamp(20px,2.6vw,36px)] py-3">
      <TicketButton variant="line" onClick={send} disabled={!status} aria-controls="demo-frame">
        {running ? <Square /> : <Play />}
        {running ? "Stop the stack" : "Start the stack"}
      </TicketButton>
      <span className="font-mono text-xs text-ink-2" aria-live="polite">
        {status ? `${running} of ${status.total} sample services running` : "loading the demo…"}
      </span>
    </div>
  );
}

function CopyLines({ lines }: { lines: string[] }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(t);
  }, [copied]);
  return (
    <button
      type="button"
      onClick={() =>
        void navigator.clipboard.writeText(lines.join("\n")).then(
          () => setCopied(true),
          () => setCopied(false),
        )
      }
      className="flex items-center gap-1.5 text-[12.5px] text-fg-2 hover:text-fg"
      aria-label="Copy the install commands"
    >
      {copied ? <Check className="size-3.5 text-ok" /> : <Copy className="size-3.5" />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/* ---------------- what it's for: four tickets on one rail ---------------- */

const USES: { title: string; body: string; state: State; stamp: string; color: string; log: { t: string; tone?: "bad" | "ok" | "dim" }[] }[] = [
  {
    title: "Bring up the whole stack",
    body: "Start one service with one click, or a whole group in the order it needs. Each starts with its own command, folder, virtualenv and variables.",
    state: "running",
    stamp: "3 running",
    color: "#7aa2f7",
    log: [{ t: "auth-service    ready on :3001" }, { t: "api-gateway     listening on :4000" }, { t: "billing-worker  Uvicorn running", tone: "ok" }],
  },
  {
    title: "Find the service that broke",
    body: "Every log prints beneath its ticket, side by side. A crash is marked where you can see it, not in a terminal tab you forgot.",
    state: "crashed",
    stamp: "Crashed",
    color: "#e0b46c",
    log: [
      { t: "billing-worker  connecting to postgres…", tone: "dim" },
      { t: "Error: connect ECONNREFUSED 127.0.0.1:5432", tone: "bad" },
      { t: "exited with code 1", tone: "bad" },
    ],
  },
  {
    title: "Test a request across services",
    body: "Write a flow once: requests that pass values along, with checks on each response. Run it again after every change.",
    state: "running",
    stamp: "Passed",
    color: "#c49bf2",
    log: [{ t: "POST /orders        201  182 ms" }, { t: "GET  /orders/8f2c   200   41 ms" }, { t: "3 of 3 checks passed", tone: "ok" }],
  },
  {
    title: "See who calls whom",
    body: "The map draws your services and the links between them, from config, code and the traffic it watched. You keep or remove each link.",
    state: "starting",
    stamp: "Mapping",
    color: "#4fc8d8",
    log: [
      { t: "api-gateway → auth-service    config" },
      { t: "auth-service → billing-worker traffic" },
      { t: "billing-worker → postgres     compose", tone: "dim" },
    ],
  },
];

function Uses() {
  const reduce = useReducedMotion();
  return (
    <section aria-labelledby="uses-h" className="border-t border-line px-[clamp(16px,3vw,32px)] py-[clamp(64px,9vw,128px)]">
      <div className="max-w-[60ch]">
        <h2 id="uses-h" className="text-[clamp(1.75rem,3.1vw,2.6rem)] leading-[1.12] font-bold tracking-[-0.03em] text-balance">
          For the stack you run on your own laptop.
        </h2>
        <p className="mt-4 text-base leading-[1.6] text-fg-2">
          Five to ten services, in Node, Python, Go or anything else, that you start by hand in separate windows today. Auxin puts them on one rail.
        </p>
      </div>
      <div className="mt-12">
        <Rail
          clips={["left-[12.5%] max-lg:hidden", "left-[37.5%] max-lg:hidden", "left-[62.5%] max-lg:hidden", "left-[87.5%] max-lg:hidden"]}
          draw={false}
          flush
        />
        {/* Lanes packed edge to edge on one rail, as on the app's board. */}
        <ol className="grid gap-px bg-line sm:grid-cols-2 lg:grid-cols-4">
          {USES.map((u, i) => (
            <motion.li
              key={u.title}
              className="flex flex-col bg-rail"
              initial={reduce ? false : { opacity: 0, y: -14 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: "-80px" }}
              transition={{ duration: 0.55, delay: i * 0.09, ease: EASE }}
            >
              <article className="flex flex-1 flex-col">
                <header className="on-paper flex items-center gap-2 bg-paper px-3.5 py-2.5 text-ink">
                  <Ident color={u.color} />
                  <h3 className="min-w-0 flex-1 text-[15px] leading-tight font-bold tracking-tight">{u.title}</h3>
                  <Stamp state={u.state}>{u.stamp}</Stamp>
                </header>
                <p className="px-3.5 pt-3 text-[14.5px] leading-[1.55] text-fg-2">{u.body}</p>
                <pre className="mt-auto border-t border-line px-3.5 py-3 text-[11.5px] leading-[18px] whitespace-pre-wrap [overflow-wrap:break-word]">
                  {u.log.map((l) => (
                    <span
                      key={l.t}
                      className={cx(
                        "block",
                        l.tone === "bad" ? "bg-bad/10 text-bad-soft" : l.tone === "ok" ? "text-ok" : l.tone === "dim" ? "text-fg-3" : "text-fg",
                      )}
                    >
                      {l.t}
                    </span>
                  ))}
                </pre>
              </article>
            </motion.li>
          ))}
        </ol>
        <div className="mt-4 flex flex-wrap items-baseline justify-between gap-3">
          <p className="text-[12.5px] text-fg-3">Sample output.</p>
          <Link to="/features" className="inline-flex items-center gap-1.5 text-[15px] font-semibold text-fg hover:underline">
            Everything Auxin does <ArrowRight className="size-4" />
          </Link>
        </div>
      </div>
    </section>
  );
}

/* ---------------- how to use it: four steps, an order line that draws as you read ---------------- */

const STEPS: { title: string; body: string; detail: ReactNode }[] = [
  {
    title: "Open the folder that holds your repos",
    body: "Auxin reads each one: package.json scripts, Procfiles, Makefile targets, Python entry points and virtualenvs, go.mod, Cargo.toml. No config file to write first.",
    detail: "Open folder… · ~/code",
  },
  {
    title: "Press start",
    body: "Start a service from its row, or a whole group, in order if it needs one. If a guess is wrong, set the command, working folder and variables yourself.",
    detail: (
      <>
        <Play className="inline size-3 align-[-1px]" /> Start all
      </>
    ),
  },
  {
    title: "Read every log in one place",
    body: "Each log prints beneath its ticket. Search them, follow the newest line, and see a crash the moment it happens.",
    detail: "⌘K jumps to any service, group or flow",
  },
  {
    title: "Run a flow when you want to test",
    body: "Chain HTTP requests across your services, check each response, and watch what every request sets off.",
    detail: "⌘⇧↵ runs the open flow",
  },
];

const DETECTED = [
  { name: "api-gateway", cmd: "npm run dev", kind: "node · express", color: "#7aa2f7" },
  { name: "auth-service", cmd: "npm run start:dev", kind: "node · nest", color: "#c49bf2" },
  { name: "billing-worker", cmd: "uvicorn main:app --reload", kind: "python · .venv", color: "#e0b46c" },
  { name: "queue-router", cmd: "go run .", kind: "go", color: "#4fc8d8" },
  { name: "pricing-model", cmd: "python main_local.py", kind: "python · .venv", color: "#9fd36c" },
  { name: "db-migrations", cmd: "make migrate-watch", kind: "make", color: "#f08a9b" },
  { name: "web-console", cmd: "npm run dev", kind: "node · vite", color: "#6fd6bd" },
];

function HowTo() {
  const list = useRef<HTMLOListElement>(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: list, offset: ["start 75%", "end 55%"] });
  const grow = useTransform(scrollYProgress, [0, 1], [0, 1]);
  return (
    <section
      aria-labelledby="how-h"
      className="grid gap-[clamp(28px,5vw,80px)] border-t border-line px-[clamp(16px,3vw,32px)] py-[clamp(64px,9vw,128px)] lg:grid-cols-[minmax(0,6fr)_minmax(0,6fr)]"
    >
      <div>
        <h2 id="how-h" className="text-[clamp(1.75rem,3.1vw,2.6rem)] leading-[1.12] font-bold tracking-[-0.03em] text-balance">
          From a folder of repos to a running stack.
        </h2>
        <ol ref={list} className="relative mt-10 grid gap-9">
          <span aria-hidden className="absolute top-3 bottom-3 left-[11.5px] w-px bg-line-strong" />
          <motion.span aria-hidden className="absolute top-3 bottom-3 left-[11.5px] w-px origin-top bg-ok" style={{ scaleY: reduce ? 1 : grow }} />
          {STEPS.map((s, i) => (
            <li key={s.title} className="relative grid grid-cols-[24px_minmax(0,1fr)] gap-4">
              <span className="z-10 grid size-6 place-items-center rounded-full bg-ok font-mono text-xs font-semibold text-rail">{i + 1}</span>
              <div>
                <h3 className="text-lg leading-snug font-semibold tracking-tight">{s.title}</h3>
                <p className="mt-1.5 max-w-[56ch] text-[15px] leading-[1.6] text-fg-2">{s.body}</p>
                <p className="mt-2 font-mono text-xs text-fg-3">{s.detail}</p>
              </div>
            </li>
          ))}
        </ol>
        <Link to="/guide" className="mt-10 inline-flex items-center gap-1.5 text-[15px] font-semibold text-fg hover:underline">
          Read the full guide <ArrowRight className="size-4" />
        </Link>
      </div>
      <figure className="h-fit overflow-hidden rounded-md border border-line bg-rail lg:sticky lg:top-24">
        <div className="on-paper flex h-10 items-center gap-2.5 bg-paper px-3.5 text-ink">
          <span className="font-mono text-[13px] font-semibold">~/code</span>
          <span className="flex-1" />
          <span className="font-mono text-xs text-ink-2">{DETECTED.length} services found</span>
        </div>
        <ol className="py-1.5">
          {DETECTED.map((d, i) => (
            <li
              key={d.name}
              className="grid min-h-[34px] grid-cols-[3px_22px_minmax(0,1fr)] items-center gap-x-2.5 border-line px-3.5 py-1 text-[13.5px] not-first:border-t sm:grid-cols-[3px_22px_minmax(110px,0.9fr)_minmax(0,1.2fr)_minmax(0,1fr)]"
            >
              <Ident color={d.color} />
              <span className="font-mono text-xs text-fg-3">{String(i + 1).padStart(2, "0")}</span>
              <span className="font-semibold">{d.name}</span>
              <span className="truncate font-mono text-[12.5px] max-sm:col-start-3">{d.cmd}</span>
              <span className="truncate font-mono text-xs text-fg-3 max-sm:col-start-3">{d.kind}</span>
            </li>
          ))}
        </ol>
        <figcaption className="border-t border-line px-3.5 py-2.5 text-[12.5px] text-fg-3">Sample workspace. Your folder, your services.</figcaption>
      </figure>
    </section>
  );
}

/* ---------------- a request's trace: hops light in order ---------------- */

const HOPS = [
  { name: "api-gateway", ms: "180 ms", color: "#7aa2f7", edge: "measured" as const },
  { name: "auth-service", ms: "50 ms", color: "#c49bf2", edge: "approx" as const },
  { name: "billing-worker", ms: "≈30 ms", color: "#e0b46c" },
];

function Trace() {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { once: true, margin: "-120px" });
  const reduce = useReducedMotion();
  const [lit, setLit] = useState(reduce ? HOPS.length * 2 : 0);
  useEffect(() => {
    if (!seen || reduce) return;
    // As in the app: each hop goes live (amber), then lands (green), in order.
    const t = window.setInterval(() => setLit((n) => (n >= HOPS.length * 2 ? (window.clearInterval(t), n) : n + 1)), 260);
    return () => window.clearInterval(t);
  }, [seen, reduce]);
  return (
    <section
      aria-labelledby="trace-h"
      className="grid gap-[clamp(28px,5vw,80px)] border-t border-line px-[clamp(16px,3vw,32px)] py-[clamp(64px,9vw,128px)] lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"
    >
      <div>
        <h2 id="trace-h" className="text-[clamp(1.75rem,3.1vw,2.6rem)] leading-[1.12] font-bold tracking-[-0.03em] text-balance">
          Follow one request through every service.
        </h2>
        <p className="mt-4 max-w-[58ch] text-base leading-[1.6] text-fg-2">
          Every request a flow sends is tagged, so Auxin can find it again in each service's log, or in its OpenTelemetry spans when the service sends them.
        </p>
        <p className="mt-3.5 max-w-[58ch] text-base leading-[1.6] text-fg-2">
          With spans you read what happened in plain words, while it happens: what was stored in Redis, which queue a message went to, which worker picked it up
          and which model an agent asked. Times read from log lines are approximate, and Auxin marks them.
        </p>
        <Link to="/features/trace" className="mt-6 inline-flex items-center gap-1.5 text-[15px] font-semibold text-fg hover:underline">
          More on tracing <ArrowRight className="size-4" />
        </Link>
      </div>
      <div ref={ref} className="overflow-hidden rounded-md border border-line bg-rail">
        <ol className="grid gap-2 p-3.5">
          {[
            ["POST", "{{api-gateway}}/orders", "201 · 182 ms"],
            ["GET", "{{api-gateway}}/orders/{{orderId}}", "200 · 41 ms"],
            ["GET", "{{billing-worker}}/invoices?order={{orderId}}", "200 · 64 ms"],
          ].map(([verb, url, res], i) => (
            <li
              key={url}
              className="grid min-h-10 grid-cols-[24px_44px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-md border border-line bg-surface py-1 pr-3 pl-2 font-mono text-[13px] max-sm:grid-cols-[24px_40px_minmax(0,1fr)]"
            >
              <span className="grid size-6 place-items-center rounded-full bg-ok text-xs font-semibold text-rail">{i + 1}</span>
              <span className="font-semibold text-fg-2">{verb}</span>
              <span className="truncate">{url}</span>
              <span className="text-xs text-ok max-sm:col-start-3">{res}</span>
            </li>
          ))}
        </ol>
        <div
          className="flex flex-wrap items-center gap-y-2.5 border-t border-line px-3.5 py-5"
          aria-label="Trace of request 1: api-gateway 180 milliseconds, auth-service 50 milliseconds, billing-worker approximately 30 milliseconds"
        >
          {HOPS.map((h, i) => {
            const step = lit - i * 2;
            const state = step >= 2 ? "done" : step === 1 ? "live" : "idle";
            return (
              <span key={h.name} className="flex items-center">
                <span
                  className={cx(
                    "inline-flex h-[34px] items-center gap-2 rounded-md px-3 text-[13px] font-semibold transition-colors duration-300",
                    state === "idle" ? "bg-surface-2 text-fg-3" : "on-paper bg-paper text-ink",
                    state === "live" && "ring-2 ring-warm",
                  )}
                >
                  <Ident color={h.color} />
                  {h.name}
                  <span className={cx("font-mono text-xs font-normal", state === "idle" ? "text-fg-3" : "text-ink-2")}>
                    {state === "done" ? h.ms : state === "live" ? "…" : ""}
                  </span>
                </span>
                {h.edge && (
                  <span
                    aria-hidden
                    className={cx(
                      "inline-block h-0 w-[clamp(18px,3vw,40px)] border-t-2 transition-colors duration-300",
                      h.edge === "approx" ? "border-dashed" : "border-solid",
                      step >= 2 ? (h.edge === "approx" ? "border-fg-3" : "border-ok") : "border-line-strong",
                    )}
                  />
                )}
              </span>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-x-4.5 gap-y-1.5 border-t border-line px-3.5 py-2.5 text-[12.5px] text-fg-3">
          <span className="inline-flex items-center gap-2">
            <span className="inline-block w-[22px] border-t-2 border-ok" /> measured (spans)
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="inline-block w-[22px] border-t-2 border-dashed border-fg-3" /> ≈ approximate (log lines)
          </span>
          <span>Sample run.</span>
        </div>
      </div>
    </section>
  );
}

/* ---------------- local only ---------------- */

function Local() {
  const items = [
    [
      "No account, no cloud.",
      "Auxin makes no network calls of its own. If you switch it on for a service, that service's requests to its own Langfuse pass through Auxin.",
    ],
    ["Your work is files in your repo.", "Flows, environments and the service map live in .auxin/, ready to commit and share."],
    ["Secrets stay out of git.", "They go to *.secret.json files that Auxin adds to .gitignore."],
    ["No orphans.", "Quitting Auxin stops every service and what it left running. Only daemons and containers that detach go on."],
  ];
  return (
    <section
      aria-labelledby="local-h"
      className="grid gap-[clamp(28px,5vw,80px)] border-t border-line px-[clamp(16px,3vw,32px)] py-[clamp(64px,9vw,128px)] lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"
    >
      <h2 id="local-h" className="text-[clamp(1.75rem,3.1vw,2.6rem)] leading-[1.12] font-bold tracking-[-0.03em] text-balance">
        Your work stays on your machine.
      </h2>
      <ul className="border-t border-line-strong">
        {items.map(([b, t]) => (
          <li key={b} className="border-b border-line py-4 text-base leading-[1.55] text-fg-2">
            <strong className="font-semibold text-fg">{b}</strong> {t}
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ---------------- close ---------------- */

function Close() {
  return (
    <section aria-labelledby="close-h" className="bg-rail px-[clamp(16px,3vw,32px)] pb-[clamp(48px,7vw,96px)]">
      <div className="rail-bar" />
      <div className="on-paper flex flex-wrap items-center gap-2.5 bg-paper px-[clamp(18px,2.4vw,32px)] py-[18px] text-ink">
        <Ident color="#7aa2f7" className="h-7" />
        <h2 id="close-h" className="mr-3 ml-1 font-display text-[clamp(1.6rem,2.6vw,2.2rem)] leading-none font-extrabold tracking-[-0.035em]">
          Get Auxin
        </h2>
        <span className="flex-1 max-sm:basis-full" />
        <TicketButton variant="go" to="/download">
          <Download /> Download
        </TicketButton>
        <TicketButton variant="line" href={REPO_URL}>
          <Star /> Star on GitHub
        </TicketButton>
        <TicketButton to="/guide">
          <BookOpen /> Read the guide
        </TicketButton>
      </div>
    </section>
  );
}
