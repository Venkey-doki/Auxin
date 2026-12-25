import { A, Code } from "@/components/doc";
import { Ring } from "@/components/Ring";
import { Way } from "@/components/Way";
import { REPO_URL } from "@/lib/release";
import { cn } from "@/lib/utils";

/** The way a command takes today, from left to right on a wide page and from top to bottom on a narrow one. */
const PLACES: { name: string; what: string; left: string; top: string }[] = [
  { name: "Your agent", what: "runs a command", left: "wide:left-[4%]", top: "max-wide:top-[20px]" },
  { name: "The auxin command", what: "asks the app", left: "wide:left-[34%]", top: "max-wide:top-[108px]" },
  { name: "The control socket", what: "on your machine only", left: "wide:left-[64%]", top: "max-wide:top-[262px]" },
  { name: "Auxin", what: "does it, and answers", left: "wide:left-[92%]", top: "max-wide:top-[350px]" },
];

/** What an answer would travel on: the socket that the auxin command uses today, drawn as the river pulled straight. */
export function Local() {
  return (
    <section aria-labelledby="local-title" className="pt-24 pr-5 pl-[2.9rem] sm:pl-20 wide:pt-32 wide:pr-0 wide:pl-[19vw]">
      <div data-land="right" className="land wide:pr-[5vw]">
        <h2 id="local-title" className="section-title max-w-[15ch]">
          It would stay on your machine
        </h2>
        <div className="mt-5 grid gap-x-14 gap-y-4 text-[1.0625rem] leading-[1.6] wide:max-w-[62rem] wide:grid-cols-2">
          <p className="max-w-[60ch] text-pretty">
            The auxin command reaches the open app through a socket on your own computer: a file that only your user can open, or a named pipe on Windows.
            Nothing listens on the network for it. The MCP server would use the same socket, so it could do what the command does, and only while Auxin is open.
          </p>
          <p className="max-w-[60ch] text-pretty">
            One thing is up to your assistant. What it reads, such as a log line, goes wherever that assistant sends its questions. You can read how the socket
            works in <A to={`${REPO_URL}/blob/main/src-tauri/src/control.rs`}>control.rs</A>.
          </p>
        </div>
      </div>
      <div className="land relative mt-10 h-[424px] wide:mt-14 wide:h-[326px]">
        <div data-land="right" className="absolute inset-0 wide:bottom-[296px]" aria-hidden />
        <div
          data-strait=""
          className="absolute inset-x-0 top-0 h-[380px] wide:top-[56px] wide:right-[calc(max(128px,9.5vw)+46px)] wide:h-[216px]"
          aria-hidden
        />
        <div data-land="left" className="absolute top-[272px] bottom-0 left-0 max-wide:hidden wide:right-[calc(max(128px,9.5vw)+64px)]" aria-hidden />
        <ol aria-label="The way a command takes today" className="absolute inset-0 wide:right-[calc(max(128px,9.5vw)+46px)] wide:text-fg">
          {PLACES.map((p) => (
            <li key={p.name} className={cn("absolute max-wide:left-0 wide:top-[164px]", p.left, p.top)}>
              <Way className="left-[calc(-2.9rem+16px)] sm:left-[-54px] wide:left-0" />
              <p className="absolute top-[-12px] left-0 w-[15rem] leading-snug wide:top-[18px] wide:left-[-9px] wide:w-max" data-keep>
                <span className="stands block text-[1.0625rem]">{p.name}</span>
                <span className="block text-[15px] text-ink-2 wide:text-fg-2">{p.what}</span>
              </p>
            </li>
          ))}
        </ol>
        {/* The planned one stands beside the command, on a way of its own into the same socket. */}
        <div className="absolute top-[176px] left-0 wide:top-[92px] wide:left-0 wide:right-[calc(max(128px,9.5vw)+46px)] wide:h-[72px]">
          <svg className="absolute inset-0 size-full max-wide:hidden" viewBox="0 0 100 72" preserveAspectRatio="none" fill="none" aria-hidden>
            <path
              d="M4 72C12 72 18 14 34 14S56 72 64 72"
              stroke="var(--color-paper)"
              strokeOpacity="0.75"
              strokeWidth="1.75"
              strokeDasharray="7 6"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <div className="water absolute top-[14px] left-[34%] max-wide:hidden">
            <Ring planned state="still" className="absolute -top-[30px] -left-[30px]" />
          </div>
          <p
            className="absolute top-[-14px] left-0 w-max rounded-[4px] border-[1.5px] border-dashed border-ink-2 px-3 py-2 leading-snug wide:top-[-10px] wide:left-[calc(34%+20px)] wide:border-0 wide:p-0 wide:text-fg"
            data-keep
          >
            <span className="moves block text-[1.0625rem]">The MCP server, planned</span>
            <span className="block text-[15px] text-ink-2 wide:hidden">would take the command’s place</span>
          </p>
        </div>
      </div>
      <p className="sr-only">
        The planned MCP server would stand between your agent and the control socket, as <Code>auxin</Code> does today.
      </p>
    </section>
  );
}
