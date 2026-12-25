import { ChartPage } from "@/components/ChartPage";

export function Download() {
  return (
    <ChartPage title="Download Auxin" description="Download Auxin for macOS, Windows or Linux, or build it from source.">
      <section className="px-5 pt-32 pb-24 md:px-[5vw] wide:pt-44">
        <div data-land="left" data-land-narrow="full" className="land relative max-w-[44rem]">
          <h1 className="display text-[clamp(2.5rem,5.4vw,4.75rem)]">Download Auxin</h1>
          <p className="mt-6 max-w-[34rem] text-[1.1875rem] leading-normal">There is no release yet. Build it from source.</p>
        </div>
      </section>
    </ChartPage>
  );
}
