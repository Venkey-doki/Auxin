import { whole } from "@/components/doc";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TOOLS } from "@/content/mcp";

/** The plan as a table. On a narrow page each tool is a small text of its own, still a row to a screen reader. */
export function Tools() {
  return (
    <section aria-labelledby="tools-title" className="pt-28 pr-5 pl-[2.9rem] sm:pl-20 wide:pt-56 wide:pr-[5vw] wide:pl-[19vw]">
      <div data-land="right" data-apart className="land relative">
        <h2 id="tools-title" className="section-title">
          What it would offer
        </h2>
        <p className="mt-4 max-w-[36rem] text-[1.0625rem] leading-normal text-pretty">
          Six tools for an assistant to call. This is a plan, so their names may change. You can do most of it today, with a command.
        </p>
        <Table className="mt-10 text-[1.0625rem] max-md:block">
          <TableHeader className="max-md:sr-only">
            <TableRow className="border-b-[1.5px] border-ink hover:bg-transparent">
              <TableHead className="stands h-10 w-[21%] pl-0 text-[15px]">Planned tool</TableHead>
              <TableHead className="stands h-10 text-[15px]">What it would do</TableHead>
              <TableHead className="stands h-10 w-[37%] pr-0 text-[15px]">Today</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="max-md:block max-md:border-t-[1.5px] max-md:border-ink">
            {TOOLS.map((t) => (
              <TableRow key={t.name} className="border-paper-line hover:bg-transparent max-md:block max-md:py-5">
                <TableCell className="py-4 pl-0 align-baseline max-md:block max-md:p-0">
                  <span className="inline-block rounded-[4px] border-[1.5px] border-dashed border-ink-2 px-2 py-0.5 font-mono text-[14px]">{t.name}</span>
                </TableCell>
                <TableCell className="py-4 align-baseline text-[1.0625rem] leading-normal whitespace-normal max-md:mt-2.5 max-md:block max-md:p-0">
                  <span className="block max-w-[30rem] text-pretty">{t.would}</span>
                </TableCell>
                <TableCell className="py-4 pr-0 align-baseline whitespace-normal max-md:mt-2 max-md:block max-md:p-0">
                  <span className="text-[1rem] text-ink-2 md:hidden" aria-hidden>
                    Today:{" "}
                  </span>
                  <code className="text-[14px]">{whole(t.today)}</code>
                  {t.note && <span className="mt-1 block max-w-[24rem] text-[1rem] text-pretty text-ink-2">{t.note}</span>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
