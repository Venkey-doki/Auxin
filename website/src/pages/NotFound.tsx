import { Link } from "react-router";
import { ChartPage } from "@/components/ChartPage";
import { Button } from "@/components/ui/button";

export function NotFound() {
  return (
    <ChartPage title="Page not found" description="This address leads nowhere on this site.">
      <section className="grid place-items-center px-5 pt-44 pb-32 wide:pt-52">
        <div data-land="island" data-land-narrow="island" className="land relative w-[17rem] text-center sm:w-[30rem]">
          <h1 className="display text-[clamp(2.1rem,5vw,4.25rem)]">There is no page here</h1>
          <p className="mx-auto mt-5 max-w-[26rem] text-[1.0625rem] leading-normal">The address may be old, or have a typing mistake in it.</p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Button asChild className="stands h-12 rounded-[4px] bg-ink px-5 text-[1rem] text-paper hover:bg-surface-3">
              <Link to="/">Start page</Link>
            </Button>
            <Button
              asChild
              variant="outline"
              className="stands h-12 rounded-[4px] border-[1.5px] border-ink bg-transparent px-5 text-[1rem] hover:bg-ink hover:text-paper"
            >
              <Link to="/docs">Docs</Link>
            </Button>
          </div>
        </div>
      </section>
    </ChartPage>
  );
}
