import { Link } from "react-router";
import { BuildCommands } from "@/components/Commands";
import { BUILD } from "@/content/site";
import { useRelease } from "@/lib/release";

const NEXT = [
  { to: "/docs", name: "Docs", what: "From the first folder to the last setting" },
  { to: "/examples", name: "Examples", what: "Stacks and flows to copy, easy ones first" },
  { to: "/developer", name: "Developer", what: "Who makes it" },
];

/** How to get it, and where to read on. It stands on the left bank; the river passes it on the right, on its way to the footer. */
export function Build() {
  const release = useRelease();
  return (
    <section aria-labelledby="build-title" className="pt-24 pr-5 pb-24 pl-[2.9rem] sm:pl-20 wide:pt-[17rem] wide:pr-0 wide:pb-28 wide:pl-[5vw]">
      <div data-land="left" className="land wide:mr-[calc(max(128px,9.5vw)+64px)]">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-x-16 gap-y-7 wide:w-[73vw] wide:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] wide:items-start">
          <div>
            <h2 id="build-title" className="section-title">
              {BUILD}
            </h2>
            <p className="mt-4 max-w-[26rem] text-[1.0625rem] leading-normal">
              {!release && "There is no release to download yet. "}
              You need Rust and Node 22.12 or newer.{" "}
              <Link to="/download" className="link inline-block">
                {release && release !== "unreachable" ? "Or download a release" : "What each system needs"}
              </Link>
            </p>
          </div>
          <div>
            <BuildCommands />
            <ul className="mt-7">
              {NEXT.map((n) => (
                <li key={n.to}>
                  <Link to={n.to} className="group flex flex-wrap items-baseline gap-x-4 py-2">
                    <span className="stands link text-[1.25rem] group-hover:decoration-current">{n.name}</span>
                    <span className="text-[1rem] text-ink-2">{n.what}</span>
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
