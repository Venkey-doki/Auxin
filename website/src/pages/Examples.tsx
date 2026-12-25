import { ChartPage } from "@/components/ChartPage";

export function Examples() {
  return (
    <ChartPage
      title="Examples"
      description="Worked examples to copy: from two services started in order to a request followed through a queue and a model call."
    >
      <section className="px-5 pt-32 pb-24 md:px-[5vw] wide:pt-44">
        <div data-land="left" data-land-narrow="full" className="land relative max-w-[44rem]">
          <h1 className="display text-[clamp(2.5rem,5.4vw,4.75rem)]">Examples</h1>
          <p className="mt-6 max-w-[34rem] text-[1.1875rem] leading-normal">Worked examples to copy, from easy to hard.</p>
        </div>
      </section>
    </ChartPage>
  );
}
