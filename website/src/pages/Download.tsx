import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { Link } from "react-router";
import { ChartPage } from "@/components/ChartPage";
import { Commands } from "@/components/Commands";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Way } from "@/components/Way";
import { HEADS } from "@/content/heads";
import { Files } from "@/download/Files";
import { Source } from "@/download/Source";
import { SYSTEMS } from "@/download/systems";
import { detectOS, OS_NAME, REPO, REPO_URL, useRelease, type OS } from "@/lib/release";
import { cn } from "@/lib/utils";

const ORDER: OS[] = ["mac", "windows", "linux"];
const label = "absolute top-[-13px] left-[22px] leading-snug whitespace-nowrap";

/** The files of the newest release, asked from GitHub when the page opens. Until there is one, how to build it. */
export function Download() {
  const latest = useRelease();
  const [mine] = useState(detectOS);
  const [os, setOs] = useState<OS>(mine ?? "mac");
  const release = latest && latest !== "unreachable" ? latest : undefined;
  const found = release ? `Auxin ${release.version}` : latest === null ? "No release yet" : latest ? "No answer" : "Asking";
  return (
    <ChartPage {...HEADS["/download"]} end={<span className="moves text-[17px]">Your stack, in one window</span>}>
      <section aria-labelledby="download-title" className="relative px-5 pt-[7.2rem] md:px-[5vw] wide:pt-[9.4rem]">
        <div data-land="left" data-land-narrow="full" className="land relative max-w-[42rem]">
          <h1 id="download-title" className="display text-[clamp(2.7rem,11.4vw,4.6rem)] wide:text-[clamp(3.6rem,5.3vw,5.4rem)]">
            {release ? "Download Auxin" : "Get Auxin"}
          </h1>
          <p className="mt-5 min-h-[3.2em] max-w-[36rem] text-[1.0625rem] leading-normal text-pretty wide:text-[1.1875rem]" aria-live="polite">
            {release ? (
              `Version ${release.version}. Free, for macOS, Windows and Linux.`
            ) : latest === null ? (
              <>
                There is no release to download yet. Until the first one, build Auxin from its source.{" "}
                <a href={`${REPO_URL}/releases`} className="link">
                  Watch the releases
                </a>
              </>
            ) : latest ? (
              <>
                GitHub did not answer, so this page can’t tell whether there is a release. Look at{" "}
                <a href={`${REPO_URL}/releases`} className="link">
                  the releases
                </a>{" "}
                yourself, or build Auxin from its source.
              </>
            ) : (
              "Asking GitHub for the newest release."
            )}
          </p>
          <Tabs value={os} onValueChange={(v) => setOs(v as OS)} className="mt-6 flex-col gap-0">
            <TabsList aria-label="Your system" className="h-auto! w-full justify-start gap-0 rounded-none border-b-[1.5px] border-ink bg-transparent p-0">
              {ORDER.map((o) => (
                <TabsTrigger
                  key={o}
                  value={o}
                  className="stands h-12 flex-none rounded-t-[4px] rounded-b-none border-0 px-4 text-[1rem] text-ink hover:bg-paper-2 data-active:bg-ink data-active:text-paper data-active:shadow-none! sm:px-5"
                >
                  {OS_NAME[o]}
                  {o === mine && <span className="moves text-[0.875rem] max-sm:sr-only">yours</span>}
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value={os} className="pt-6 text-[1.0625rem]">
              {!mine && (
                <p className="mb-6 max-w-[34rem] text-pretty">
                  Auxin runs on a computer, and this looks like a phone or a tablet. Open this page there when you want to install it.
                </p>
              )}
              {SYSTEMS[os].tried && <p className="mb-6 max-w-[36rem] text-pretty">{SYSTEMS[os].tried}</p>}
              {release ? <Files release={release} os={os} /> : <Source os={os} />}
            </TabsContent>
          </Tabs>
        </div>

        {/* The check that this page makes, drawn as the request it is. */}
        <div className="water max-wide:hidden" aria-hidden>
          <Way className="top-[13.4rem] right-[20vw]">
            <span data-keep className={label}>
              <span className="stands block text-[1.0625rem]">This page</span>
              <span className="block text-[15px] text-fg-2">asks for the newest release</span>
            </span>
          </Way>
          <Way className="top-[21.4rem] right-[27vw]">
            <span data-keep className={label}>
              <span className="stands block text-[1.0625rem]">GitHub</span>
              <span className="block font-mono text-[13px] text-fg-2">{REPO}</span>
            </span>
          </Way>
          <Way className="top-[31.4rem] right-[31.5vw]">
            <span data-keep key={found} className={cn(label, "reading top-[-1.35rem] text-[clamp(1.9rem,2.9vw,2.6rem)] leading-tight moves")}>
              {found}
            </span>
          </Way>
        </div>
      </section>

      <section aria-labelledby="install-title" className="pt-40 pr-5 pb-16 pl-[2.9rem] sm:pl-20 wide:pt-80 wide:pr-[5vw] wide:pl-[24vw]">
        <div data-land="right" data-apart className="land relative max-wide:pt-8">
          <h2 id="install-title" className="section-title">
            Install a download
          </h2>
          <p className="mt-4 max-w-[36rem] text-[1.0625rem] leading-normal text-pretty">
            {release
              ? `What to do with the file on ${OS_NAME[os]}.`
              : `For ${OS_NAME[os]}, once there is a release. If you built Auxin yourself, you can skip this.`}
          </p>
          <ul className="mt-11 space-y-10">
            {SYSTEMS[os].steps.map((step, i) => (
              <li key={i} className="relative grid grid-cols-[minmax(0,1fr)] gap-x-12 gap-y-2 wide:grid-cols-[minmax(0,5fr)_minmax(0,8fr)]">
                <Way className="top-[15px] left-[calc(-2.9rem+16px)] sm:left-[-54px] wide:left-[-14vw]" />
                <h3 className="text-[1.375rem] leading-[30px] font-[640] tracking-[-0.02em] text-balance [font-stretch:114%]">{step.title}</h3>
                <div className="max-w-[38rem] text-[1.0625rem] leading-[1.6]">
                  <p className="text-pretty">{step.body}</p>
                  {step.commands && <Commands lines={step.commands} label="Copy" className="mt-3" />}
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {release && (
        <section
          id="source"
          aria-labelledby="source-title"
          className="scroll-mt-6 pt-28 pr-5 pb-20 pl-[2.9rem] sm:pl-20 wide:pt-72 wide:pr-0 wide:pb-24 wide:pl-[5vw]"
        >
          <div data-land="left" className="land relative max-w-[42rem]">
            <h2 id="source-title" className="section-title mb-6">
              Or build it from source
            </h2>
            <Source os={os} heading="h3" />
          </div>
        </section>
      )}

      <section
        aria-labelledby="then-title"
        className={cn("pr-5 pb-20 pl-[2.9rem] sm:pl-20 wide:pr-0 wide:pb-24 wide:pl-[5vw]", release ? "pt-8 wide:pt-12" : "pt-12 wide:pt-72")}
      >
        <div data-land="left" className="land relative grid gap-x-16 gap-y-5 wide:w-[70vw] wide:grid-cols-2 wide:items-end">
          <div>
            <h2 id="then-title" className="section-title">
              Then open a folder
            </h2>
            <p className="mt-4 max-w-[32rem] text-[1.0625rem] leading-[1.6] text-pretty">
              Pick the one that holds your repos. Auxin lists every service it finds in it, each with a Start button.
            </p>
          </div>
          <ul className="text-[1.0625rem]">
            {[
              ["/docs/workspace", "Open your first folder"],
              ["/docs/start-services", "Start your services"],
              ["/examples", "Worked examples to copy"],
            ].map(([to, name]) => (
              <li key={to}>
                <Link to={to} className="link group inline-flex h-11 items-center gap-2">
                  {name} <ArrowRight className="size-4 transition-transform group-hover:translate-x-1" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </ChartPage>
  );
}
