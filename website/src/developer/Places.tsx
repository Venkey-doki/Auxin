import { Fragment } from "react";
import { Way } from "@/components/Way";
import { DEVELOPER } from "@/content/developer";
import { isTodo, type Place, type Todo } from "@/lib/todo";
import { cn } from "@/lib/utils";
import { Hint } from "./Hint";

const { github, linkedin, email, x, website, more = [] } = DEVELOPER;
const own: [string, string | Todo | undefined][] = [
  ["GitHub", github],
  ["LinkedIn", linkedin],
  ["Email", email],
  ["X", x],
  ["Website", website],
];
/** A place to be found: its name and its address, or a placeholder. */
const PLACES: { label: string; url: string | Todo }[] = [
  ...own.flatMap(([label, url]) => (url ? [{ label, url }] : [])),
  ...more.map((m: Place | Todo) => (isTodo(m) ? { label: "Another place", url: m } : m)),
];

const href = (url: string) => (/^\w+:/.test(url) ? url : url.includes("@") && !url.includes("/") ? `mailto:${url}` : `https://${url}`);
const readable = (url: string) => url.replace(/^(https?:\/\/(www\.)?|mailto:)/, "").replace(/\/$/, "");

/** The river winds: how far each gauge stands from the land, on a wide page. Small steps, so that the line keeps off the addresses. */
const BENDS = ["wide:ml-[3.5vw]", "wide:ml-[5.5vw]", "wide:ml-[7.5vw]", "wide:ml-[8.5vw]", "wide:ml-[7vw]", "wide:ml-[5vw]", "wide:ml-[3vw]"];

/** Every place to find the developer is a gauge on the river, one below the other. */
export function Places({ className }: { className?: string }) {
  return (
    <ul aria-label={`Where to find ${DEVELOPER.name}`} className={cn("water flex flex-col justify-around gap-y-9", className)}>
      {PLACES.map(({ label, url }, i) => (
        <li key={i} className={cn("relative w-fit", BENDS[i % BENDS.length])}>
          <Way className="top-[13px] left-[-34px]" />
          <div data-keep>
            <p className="moves text-[1.0625rem] leading-[26px]">{label}</p>
            {isTodo(url) ? (
              <Hint className="mt-1 max-w-[22rem]">{url.todo}</Hint>
            ) : (
              <a
                href={href(url)}
                rel="me"
                className="link stands inline-block py-1.5 text-[1.0625rem] [overflow-wrap:anywhere] sm:text-[1.25rem] wide:text-[clamp(1.1rem,1.4vw,1.25rem)]"
              >
                {readable(url)
                  .split("/")
                  .map((part, n) => (
                    <Fragment key={n}>
                      {n > 0 && (
                        <>
                          /<wbr />
                        </>
                      )}
                      {part}
                    </Fragment>
                  ))}
              </a>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
