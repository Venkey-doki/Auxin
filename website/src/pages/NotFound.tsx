import { lazy, Suspense, useState } from "react";
import { Search } from "lucide-react";
import { Link, useLocation } from "react-router";
import { ChartPage } from "@/components/ChartPage";
import { Button } from "@/components/ui/button";
import { Way } from "@/components/Way";
import { NOT_FOUND } from "@/content/heads";

// The search knows every word of the docs: it is fetched only when somebody wants it.
const DocsSearch = lazy(async () => ({ default: (await import("@/components/DocsSearch")).DocsSearch }));

/** A request that found no route: its line ends at the address that was asked for. */
export function NotFound() {
  const { pathname } = useLocation();
  const [searching, setSearching] = useState(false);
  const [wanted, setWanted] = useState(false);
  return (
    <ChartPage {...NOT_FOUND}>
      <section className="relative grid place-items-center px-5 pt-[17.5rem] pb-28 wide:min-h-[44rem] wide:pt-[11rem] wide:pl-[17vw]">
        <Way bend className="top-[84px] left-[62%] wide:left-[38%]" />
        <Way bend className="top-[118px] left-[34%] wide:top-[128px] wide:left-[22%]" />
        <Way color="var(--color-bad)" className="top-[176px] left-[34px] wide:top-[21rem] wide:left-[7vw]">
          <span data-keep className="absolute top-[-12px] left-[22px] w-[min(19rem,74vw)] leading-snug wide:top-[20px] wide:left-[-10px] wide:w-[17vw]">
            <span className="block truncate font-mono text-[14px]">GET {pathname}</span>
            <span className="moves block text-[1.0625rem] text-fg-2">404, no route</span>
          </span>
        </Way>
        <div data-land="island" data-land-narrow="island" className="land relative w-[17rem] text-center sm:w-[32rem]">
          <h1 className="display text-[clamp(2.1rem,5vw,4.25rem)]">There is no page here</h1>
          <p className="mx-auto mt-5 max-w-[26rem] text-[1.0625rem] leading-normal text-pretty">
            The address may be old, or have a typing mistake in it. One of these may be what you were looking for:
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Button asChild variant="ink" size="page">
              <Link to="/">Start page</Link>
            </Button>
            {[
              ["/docs", "Docs"],
              ["/examples", "Examples"],
            ].map(([to, name]) => (
              <Button key={to} asChild variant="inkOutline" size="page">
                <Link to={to}>{name}</Link>
              </Button>
            ))}
          </div>
          <Button
            variant="ghost"
            onClick={() => {
              setWanted(true);
              setSearching(true);
            }}
            className="stands mt-2 h-11 gap-2 rounded-[4px] px-4 text-[1rem] hover:bg-paper-2"
          >
            <Search /> Search the docs
          </Button>
        </div>
      </section>
      {wanted && (
        <Suspense>
          <DocsSearch open={searching} onOpenChange={setSearching} />
        </Suspense>
      )}
    </ChartPage>
  );
}
