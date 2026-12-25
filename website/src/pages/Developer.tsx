import { ChartPage } from "@/components/ChartPage";

export function Developer() {
  return (
    <ChartPage title="The developer" description="Who makes Auxin, and where to find him.">
      <section className="px-5 pt-32 pb-24 md:px-[5vw] wide:pt-44">
        <div data-land="left" data-land-narrow="full" className="land relative max-w-[44rem]">
          <h1 className="display text-[clamp(2.5rem,5.4vw,4.75rem)]">The developer</h1>
          <p className="mt-6 max-w-[34rem] text-[1.1875rem] leading-normal">Who makes Auxin, and where to find him.</p>
        </div>
      </section>
    </ChartPage>
  );
}
