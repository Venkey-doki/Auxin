import { ExternalLink } from "lucide-react";
import { ChartPage } from "@/components/ChartPage";
import { Commands } from "@/components/Commands";
import { A, Code } from "@/components/doc";
import { GithubMark } from "@/components/Logo";
import { Button } from "@/components/ui/button";
import { Way } from "@/components/Way";
import { DEVELOPER } from "@/content/developer";
import { HEADS } from "@/content/heads";
import { Hint, Text } from "@/developer/Hint";
import { PARTS } from "@/developer/parts";
import { Places } from "@/developer/Places";
import { REPO, REPO_URL, SOURCE_COMMANDS } from "@/lib/release";
import { isTodo } from "@/lib/todo";

const { name, place, role, photo, bio = [], why } = DEVELOPER;

/** Who makes Auxin, and how it is made. All that is said about the person comes from content/developer.ts. */
export function Developer() {
  return (
    <ChartPage
      {...HEADS["/developer"]}
      end={
        <>
          <span className="moves text-[17px]">Source on GitHub</span>
          <span className="ml-2.5 font-mono text-[14px] text-fg-2 max-sm:block max-sm:ml-0">{REPO}</span>
        </>
      }
    >
      <section aria-labelledby="name" className="relative px-5 pt-[7.2rem] md:px-[5vw] wide:pt-[9.4rem]">
        <div data-land="left" data-land-narrow="full" className="land relative w-fit">
          <h1 id="name" className="display text-[clamp(1.75rem,9vw,5.4rem)] text-wrap! wide:text-[clamp(4.6rem,6.35vw,6rem)]">
            {name}
          </h1>
          <p className="mt-5 text-[1.0625rem] leading-normal wide:text-[1.1875rem]">
            Makes Auxin.
            {place && (
              <>
                {" "}
                <Text value={place} />.
              </>
            )}
          </p>
        </div>
        <div className="wide:grid wide:grid-cols-[34rem_minmax(0,1fr)] wide:gap-x-[calc(64px+7vw)]">
          <div data-land="left" data-land-narrow="full" className="land relative max-w-[34rem] pt-8">
            {(photo || role || bio.length > 0) && (
              <div className="mb-10 flex flex-wrap gap-x-7 gap-y-5">
                {photo && <Portrait photo={photo} />}
                {(role || bio.length > 0) && (
                  <div className="min-w-[14rem] flex-1 space-y-3 text-[1.0625rem] leading-[1.55] text-pretty">
                    {role && (
                      <p className="stands text-[1.25rem] leading-snug">
                        <Text value={role} />
                      </p>
                    )}
                    {bio.map((line, i) => (
                      <p key={i}>
                        <Text value={line} />
                      </p>
                    ))}
                  </div>
                )}
              </div>
            )}
            <h2 className="text-[1.75rem] leading-tight font-[640] tracking-[-0.025em] text-balance [font-stretch:116%]">Why Auxin exists</h2>
            <div className="mt-4 space-y-4 text-[1.0625rem] leading-[1.6] text-pretty">
              <p>
                To test a system of five to ten services on your own machine, you open an editor window for each, start each by hand, and switch between windows
                to read the logs. Windows get buried, and nothing shows you the state of the whole system.
              </p>
              <p>Auxin puts it in one window. It reads the folder itself, so you don’t describe your services in a config file first.</p>
              {why && (
                <p>
                  <Text value={why} />
                </p>
              )}
            </div>
          </div>
          <Places className="max-wide:mt-28 max-wide:mb-8 max-wide:pl-9 sm:max-wide:pl-16 wide:pt-14" />
        </div>
      </section>

      <section aria-labelledby="made" className="pt-28 pr-5 pl-[2.9rem] sm:pl-20 wide:pt-80 wide:pr-[5vw] wide:pl-[24vw]">
        <div data-land="right" data-apart className="land relative">
          <h2 id="made" className="section-title">
            How Auxin is made
          </h2>
          <p className="mt-4 max-w-[36rem] text-[1.0625rem] leading-normal text-pretty">
            Five parts in one repository. Each name leads to its folder on GitHub.
          </p>
          <ul className="mt-12 space-y-11">
            {PARTS.map((p) => (
              <li key={p.folder} className="relative grid gap-x-12 gap-y-2 wide:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
                <Way className="top-[15px] left-[calc(-2.9rem+16px)] sm:left-[-54px] wide:left-[-14vw]" />
                <div>
                  <h3 className="text-[1.375rem] leading-[30px] font-[640] tracking-[-0.02em] [font-stretch:114%]">
                    <a href={`${REPO_URL}/tree/main/${p.folder}`} className="link">
                      {p.name}
                    </a>
                  </h3>
                  <p className="mt-1.5 font-mono text-[14px] text-ink-2">{p.folder}/</p>
                </div>
                <div className="max-w-[34rem] text-[1.0625rem] leading-[1.6]">
                  <p className="stands leading-[30px]">{p.made}</p>
                  <p className="mt-1 text-pretty">{p.what}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section aria-labelledby="part" className="relative pt-28 pr-5 pb-20 pl-[2.9rem] sm:pl-20 wide:pt-80 wide:pr-0 wide:pb-24 wide:pl-[5vw]">
        <div
          data-land="left"
          className="land relative grid grid-cols-[minmax(0,1fr)] gap-x-16 gap-y-8 wide:w-[72vw] wide:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]"
        >
          <div>
            <h2 id="part" className="section-title">
              Take part
            </h2>
            <p className="mt-4 max-w-[32rem] text-[1.0625rem] leading-[1.6] text-pretty">
              Something doesn’t work, or Auxin guesses your start command wrong? Open an issue and say which kind of project it is.
            </p>
            <div className="mt-6 flex flex-wrap gap-2">
              <Button asChild variant="ink" size="page">
                <a href={`${REPO_URL}/issues`}>
                  <GithubMark className="size-[18px]" /> Issues
                </a>
              </Button>
              <Button asChild variant="inkOutline" size="page">
                <a href={`${REPO_URL}/blob/main/CONTRIBUTING.md`}>
                  CONTRIBUTING.md <ExternalLink aria-hidden />
                </a>
              </Button>
            </div>
          </div>
          <div>
            <p className="max-w-[36rem] text-[1.0625rem] leading-[1.6] text-pretty">
              To change something yourself, start the app from the source. It reloads as you edit.
            </p>
            <Commands lines={[...SOURCE_COMMANDS.slice(0, 3), "npm run tauri dev"]} className="mt-4" />
            <p className="mt-4 max-w-[36rem] text-[1.0625rem] leading-[1.6] text-pretty">
              You need Rust and Node 22.12 or newer: <A to="/download">what else your system needs</A>.{" "}
              <span className="whitespace-nowrap">
                <Code>npm install</Code>
              </span>{" "}
              also sets up the checks that run when you commit and push. CONTRIBUTING.md explains them.
            </p>
          </div>
        </div>
      </section>
    </ChartPage>
  );
}

function Portrait({ photo }: { photo: NonNullable<typeof DEVELOPER.photo> }) {
  const frame = "h-[14rem] w-[11rem] flex-none";
  return isTodo(photo) ? (
    <Hint className={`${frame} grid! place-items-center text-center`}>{photo.todo}</Hint>
  ) : (
    <img src={photo} alt={`Portrait of ${name}`} width={176} height={224} className={`${frame} rounded-[4px] bg-paper-2 object-cover`} />
  );
}
