import { BuildCommands } from "@/components/Commands";
import { BUILD, NOTE } from "@/content/site";

/** How to get it. It stands on the left bank, below the straight river, and its land is as wide as that river is long. */
export function Build() {
  return (
    <section aria-labelledby="build-title" className="pt-16 pr-5 pb-24 pl-[2.9rem] sm:pl-20 wide:pt-28 wide:pr-0 wide:pb-24 wide:pl-[5vw]">
      <div data-land="left" className="land wide:mr-[calc(max(128px,9.5vw)+64px)]">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-x-16 gap-y-7 wide:w-[73vw] wide:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] wide:items-end">
          <div>
            <h2 id="build-title" className="display text-[clamp(2rem,4.1vw,3.6rem)]">
              {BUILD}
            </h2>
            <p className="mt-4 max-w-[30rem] text-[1.0625rem] leading-normal">{NOTE}</p>
          </div>
          <BuildCommands />
        </div>
      </div>
    </section>
  );
}
