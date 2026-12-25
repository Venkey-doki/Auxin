import type { ReactNode } from "react";
import { Link } from "react-router";
import { Commands } from "@/components/Commands";
import { Way } from "@/components/Way";
import { HOPS } from "@/content/request";
import { cn } from "@/lib/utils";

const color = (id: string) => HOPS.find((h) => h.id === id)!.color;

/** A flow of two requests, moored along the river: what is sent, what is taken from the answer, what is checked. */
export function FlowRun() {
  return (
    <section aria-labelledby="flow-title" className="relative pt-24 pr-5 pl-[2.9rem] sm:pl-20 wide:h-[1200px] wide:pt-0 wide:pr-0 wide:pl-0">
      <div data-land="left" className="land relative wide:absolute wide:top-[110px] wide:left-[5vw] wide:w-[45vw]">
        <h2 id="flow-title" className="section-title">
          Send it again after every change
        </h2>
        <p className="mt-5 max-w-[36rem] text-[1.0625rem] leading-normal">
          A flow is a chain of requests that you write once. It takes values out of one answer for the next, checks every answer, and waits for work that ends
          later. This one places an order and asks until it is done.
        </p>
      </div>
      <ol aria-label="A sample flow, checkout" className="water max-wide:mt-24 max-wide:space-y-12">
        <Moored
          name="Place the order"
          request="POST {{api-gateway}}/orders"
          ring={color("gateway")}
          className="max-wide:-ml-4 wide:top-[250px] wide:left-[66%]"
          rows={[
            ["sends", '{ "cart": 42 }'],
            ["checks", "status == 201"],
          ]}
        />
        <Moored
          name="Keep its number"
          ring={color("orders")}
          className="max-wide:ml-[4.5rem] sm:max-wide:ml-[15rem] wide:top-[500px] wide:left-[45%]"
          rows={[
            ["takes", "body.orderId"],
            ["as", "{{orderId}}"],
          ]}
        />
        <Moored
          name="Ask until it's done"
          request="GET {{api-gateway}}/orders/{{orderId}}"
          ring={color("worker")}
          className="max-wide:-ml-4 wide:top-[690px] wide:left-[17%]"
          rows={[
            ["until", 'body.state == "done"'],
            ["checks", "status == 200"],
          ]}
        />
      </ol>
      <div data-land="right" data-apart="" className="land relative max-wide:mt-24 wide:absolute wide:top-[960px] wide:right-[5vw] wide:left-[38vw]">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-x-14 gap-y-7 wide:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] wide:items-start">
          <div>
            <h3 className="text-[1.6rem] text-balance leading-[1.1] font-[640] tracking-[-0.02em] [font-stretch:116%]">The same run in one line</h3>
            <p className="mt-3 text-[1.0625rem] leading-normal">
              With <code className="text-[0.9em]">--wait</code> it also waits for the workers behind the queue, and fails if they do. Flows are files in the
              folder you open.{" "}
              <Link to="/docs/flows" className="link">
                Write a flow
              </Link>
            </p>
            <Commands lines={["auxin flow run checkout --wait"]} label="Copy" className="mt-5" />
          </div>
          <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-5 gap-y-3 wide:pt-1">
            <dt className="col-span-2 text-[15px] text-ink-2">It exits with</dt>
            <Exit code={0}>every request passed, and no work behind it was seen to fail</Exit>
            <Exit code={1}>a request or the work behind it failed</Exit>
            <Exit code={2}>the flow couldn't be run</Exit>
          </dl>
        </div>
      </div>
    </section>
  );
}

function Moored({ name, request, rows, ring, className }: { name: string; request?: string; rows: [string, string][]; ring: string; className?: string }) {
  return (
    <li className={cn("relative wide:absolute", className)}>
      <Way color={ring} className="top-[13px] left-0" />
      <div data-keep="" className="w-fit pl-7">
        <h3 className="stands text-[1.125rem] leading-[1.45]">{name}</h3>
        {request && (
          <p className="mt-0.5 text-[13.5px] break-words">
            <code>{request}</code>
          </p>
        )}
        <dl className="mt-1.5 grid w-fit grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-0.5">
          {rows.map(([word, value]) => (
            <div key={word} className="contents">
              <dt className="moves text-[15px] text-fg-2">{word}</dt>
              <dd className="text-[13.5px]">
                <code>{value}</code>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </li>
  );
}

function Exit({ code, children }: { code: number; children: ReactNode }) {
  return (
    <>
      <dt className="nums text-[2.1rem] leading-none font-[660] tracking-[-0.03em] [font-stretch:120%]">{code}</dt>
      <dd className="text-[1rem] leading-snug">{children}</dd>
    </>
  );
}
