import { ArrowRight, ExternalLink } from "lucide-react";
import { Link } from "react-router";
import { CodeFile, Code } from "@/components/doc";
import { Button } from "@/components/ui/button";
import { GithubMark } from "@/components/Logo";
import { EXIT_CODES, FOR_AGENTS, SESSION } from "@/content/mcp";
import { REPO_URL } from "@/lib/release";

/** What needs no MCP server: a coding agent that can run commands. */
export function Today() {
  return (
    <section id="today" aria-labelledby="today-title" className="scroll-mt-6 pt-16 pr-5 pl-[2.9rem] sm:pl-20 wide:pt-24 wide:pr-0 wide:pl-[5vw]">
      <div data-land="left" className="land relative wide:mr-[calc(max(128px,9.5vw)+64px)]">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-x-16 gap-y-8 wide:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
          <div>
            <h2 id="today-title" className="section-title">
              What works today
            </h2>
            <p className="mt-5 max-w-[34rem] text-[1.0625rem] leading-[1.6] text-pretty">
              A coding agent that can run shell commands can use Auxin now. The auxin command prints JSON when you add{" "}
              <span className="whitespace-nowrap">
                <Code>--json</Code>
              </span>{" "}
              to <Code>status</Code> or{" "}
              <span className="whitespace-nowrap">
                <Code>flow run</Code>,
              </span>{" "}
              and its exit code says how it went:
            </p>
            <dl className="mt-5 max-w-[34rem]">
              {EXIT_CODES.map(([code, means]) => (
                <div key={code} className="flex items-baseline gap-4 border-t border-paper-line py-2.5">
                  <dt className="nums w-4 flex-none font-mono text-[1.0625rem] font-[600]">{code}</dt>
                  <dd className="text-[1.0625rem]">{means}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div>
            <CodeFile name="Terminal" code={SESSION} />
            <p className="mt-3 max-w-[36rem] text-[15px] leading-normal text-pretty text-ink-2">
              Sample output, shortened. Every response was fine, so the run’s status is “passed”. The work behind the request failed, so the exit code is 1.
            </p>
          </div>
        </div>

        <div className="mt-16 grid grid-cols-[minmax(0,1fr)] gap-x-16 gap-y-6 wide:mt-20 wide:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
          <CodeFile name="AGENTS.md or CLAUDE.md" code={FOR_AGENTS} className="max-wide:order-2" />
          <div>
            <h3 className="text-[1.75rem] leading-tight font-[640] tracking-[-0.025em] text-balance [font-stretch:116%]">Tell your agent once</h3>
            <p className="mt-4 max-w-[34rem] text-[1.0625rem] leading-[1.6] text-pretty">
              Put this in the file your agent reads at the start. Install the command first: pick{" "}
              <strong className="font-[640]">Install command line tool</strong> in Auxin’s command palette.
            </p>
            <ul className="mt-5 space-y-1 text-[1.0625rem]">
              {[
                ["/docs/scripts", "Use Auxin in scripts"],
                ["/docs/auxin-command", "Every auxin command"],
              ].map(([to, name]) => (
                <li key={to}>
                  <Link to={to} className="link group inline-flex h-11 items-center gap-2">
                    {name} <ArrowRight className="size-4 transition-transform group-hover:translate-x-1" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Where to see it happen. No list to join, no date. */
export function Follow() {
  return (
    <section aria-labelledby="follow-title" className="relative grid place-items-center px-5 pt-44 pb-20 wide:pt-60 wide:pb-28">
      <div data-land="island" data-land-narrow="island" className="land relative w-[17rem] text-center sm:w-[30rem]">
        <h2 id="follow-title" className="display text-[clamp(1.9rem,3.6vw,3rem)]">
          Follow the work on GitHub
        </h2>
        <p className="mx-auto mt-4 max-w-[25rem] text-[1.0625rem] leading-normal text-pretty">
          When work on the MCP server starts, it will be in the repository. If you know what your assistant should be able to ask, open an issue.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button asChild variant="ink" size="page">
            <a href={REPO_URL}>
              <GithubMark className="size-[18px]" /> Auxin on GitHub
            </a>
          </Button>
          <Button asChild variant="inkOutline" size="page">
            <a href={`${REPO_URL}/issues`}>
              Issues <ExternalLink aria-hidden />
            </a>
          </Button>
        </div>
      </div>
    </section>
  );
}
