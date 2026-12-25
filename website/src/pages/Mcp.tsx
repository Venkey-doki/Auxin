import { ChartPage } from "@/components/ChartPage";

export function Mcp() {
  return (
    <ChartPage title="An MCP server, planned" description="Planned: an MCP server that lets a coding agent use Auxin.">
      <section className="px-5 pt-32 pb-24 md:px-[5vw] wide:pt-44">
        <div data-land="left" data-land-narrow="full" className="land relative max-w-[44rem]">
          <h1 className="display text-[clamp(2.5rem,5.4vw,4.75rem)]">An MCP server, planned</h1>
          <p className="mt-6 max-w-[34rem] text-[1.1875rem] leading-normal">A future feature.</p>
        </div>
      </section>
    </ChartPage>
  );
}
