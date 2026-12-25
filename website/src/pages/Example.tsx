import { useParams } from "react-router";
import { ChartPage } from "@/components/ChartPage";

export function Example() {
  const { slug } = useParams();
  return (
    <ChartPage title="Example" description="A worked example to copy.">
      <section className="px-5 pt-32 pb-24 md:px-[5vw] wide:pt-44">
        <div data-land="left" data-land-narrow="full" className="land relative max-w-[44rem]">
          <h1 className="display text-[clamp(2.5rem,5.4vw,4.75rem)]">Example</h1>
          <p className="mt-6 font-mono text-[15px]">{slug}</p>
        </div>
      </section>
    </ChartPage>
  );
}
