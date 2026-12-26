import { ChartPage } from "@/components/ChartPage";
import { HEADS } from "@/content/heads";
import { Ask } from "@/mcp/Ask";
import { Local } from "@/mcp/Local";
import { Follow, Today } from "@/mcp/Today";
import { Tools } from "@/mcp/Tools";

/** A feature that does not exist yet. What is planned is drawn dashed; the page's solid line is the way that works today. */
export function Mcp() {
  return (
    <ChartPage
      {...HEADS["/mcp"]}
      end={
        <>
          <span className="moves text-[17px]">Answered</span>
          <span className="nums ml-2.5 font-mono text-[14px] text-fg-2">exit code 0</span>
        </>
      }
    >
      <Ask />
      <Tools />
      <Local />
      <Today />
      <Follow />
    </ChartPage>
  );
}
