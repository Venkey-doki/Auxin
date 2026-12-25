/**
 * What the services did lately, whoever asked for it: a click in your own frontend, a
 * scheduled job, a script. Flows show their own requests; this lists every trace that came in.
 */
import { CircleAlert, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { StatusMark } from "../components/status";
import { cx, IconButton, Seg, SegButton, TopBar } from "../components/ui";
import { formatMs, NewAbove } from "../flows/parts";
import { useSteady } from "../flows/steady";
import { mergeSpans } from "../flows/watch";
import { api, type Span, type TraceSummary } from "../lib/api";
import { formatClock, SERVICE_COLORS } from "../lib/util";
import { selectServices, serviceForSpan, useStore } from "../state/store";
import { ServicesHealth } from "./health";
import { usePolled } from "./poll";
import { TraceView } from "./TraceView";

export function TracesScreen() {
  const otel = useStore((s) => s.otel);
  const [tab, setTab] = useState<"recent" | "services">("recent");
  return (
    <>
      <TopBar>
        <h1 className="truncate text-lg font-semibold tracking-tight">Traces</h1>
        <span className="flex-1" />
        {otel?.port && (
          <Seg label="Traces sections">
            <SegButton active={tab === "recent"} onClick={() => setTab("recent")}>
              Recent
            </SegButton>
            <SegButton active={tab === "services"} onClick={() => setTab("services")}>
              Services
            </SegButton>
          </Seg>
        )}
      </TopBar>
      {!otel?.port ? (
        <div className="grid flex-1 place-items-center p-10">
          <div className="max-w-[480px] text-center">
            <h2 className="text-xl font-semibold tracking-tight">Auxin can't receive traces</h2>
            <p className="mt-1.5 text-base text-fg-3 select-text">{otel?.error ?? "Its trace receiver isn't running."}</p>
          </div>
        </div>
      ) : tab === "recent" ? (
        <Recent port={otel.port} />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ServicesHealth port={otel.port} />
        </div>
      )}
    </>
  );
}

function Recent({ port }: { port: number }) {
  const panes = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<TraceSummary | null>(null);
  const openId = opened?.traceId;
  // The opened trace is asked for as well, because its line can go: newer traces take its place, or it
  // turns out to be a worker's and becomes part of its sender's line.
  const read = useCallback(() => Promise.all([api.otelRecent(100), openId ? api.otelTrace(openId) : null]), [openId]);
  const [recent, one] = usePolled(read) ?? [];
  if (!recent) return null;
  // Just after another one was opened, `one` is still the trace before it.
  const latest = one?.traceId === openId ? one : null;
  const openLine = recent.some((t) => t.traceId === openId) ? openId : latest?.line;
  if (!recent.length && !opened)
    return (
      <div className="min-h-0 flex-1 overflow-y-auto pt-12">
        <div className="mx-auto max-w-[480px] text-center">
          <h2 className="text-xl font-semibold tracking-tight">No traces yet</h2>
          <p className="mt-1.5 text-base text-fg-3">Requests, scheduled jobs and scripts show up here once a service sends Auxin traces of them.</p>
        </div>
        <ServicesHealth port={port} />
      </div>
    );

  // Back to the line that was opened, for the keyboard. It may be gone by now.
  const close = () => {
    const line = (which: string) => panes.current!.querySelector<HTMLElement>(`[aria-label="Recent traces"] ${which}`);
    (line('[aria-expanded="true"]') ?? line("[aria-expanded]"))?.focus();
    setOpened(null);
  };

  return (
    <div className="@container min-h-0 flex-1">
      {/* Side by side when there's room, else the opened trace goes below the list. */}
      <div
        ref={panes}
        className={cx("grid h-full", opened && "grid-rows-[minmax(0,2fr)_minmax(0,3fr)] @[860px]:grid-cols-2 @[860px]:grid-rows-[minmax(0,1fr)]")}
      >
        <TraceList traces={recent} open={openLine} onOpen={setOpened} />
        {opened && <OpenedTrace key={openId} trace={latest ?? opened} onClose={close} />}
      </div>
    </div>
  );
}

interface TraceListProps {
  traces: TraceSummary[];
  /** The line that is open. */
  open?: string;
  onOpen: (trace: TraceSummary | null) => void;
}

/** The line that somebody is on stays where it is while new ones come in on top. */
function TraceList({ traces, open, onOpen }: TraceListProps) {
  const services = useStore(selectServices);
  const [box, setBox] = useState<HTMLElement | null>(null);
  const held = useRef<Element>(null);
  const newest = traces[0]?.startMs ?? 0;
  /** The newest one when the top was last in view. */
  const seen = useRef(newest);
  const [above, setAbove] = useState(0);
  const look = () => {
    if (box!.scrollTop < 1) seen.current = newest;
    setAbove(traces.filter((t) => t.startMs > seen.current).length);
  };
  useSteady(box, held, look);

  return (
    <section ref={setBox} onScroll={look} className="@container relative min-h-0 overflow-y-auto" aria-label="Recent traces">
      <div className="pb-1.5">
        {/* Always there, so that nothing moves when it says that there are new ones. */}
        <header className="sticky top-0 z-10 flex h-8 items-center justify-between border-b border-line bg-bg px-5 text-xs text-fg-3">
          Newest first
          <NewAbove count={above} what="trace" scroller={box} />
        </header>
        {traces.map((t) => {
          const service = serviceForSpan(services, t.service);
          const isOpen = t.traceId === open;
          return (
            <button
              key={t.traceId}
              onClick={() => onOpen(isOpen ? null : t)}
              aria-expanded={isOpen}
              title={new Date(t.startMs).toLocaleString()}
              className={cx(
                "grid w-full scroll-mt-8 grid-cols-[60px_minmax(0,3fr)_minmax(0,2fr)_60px_64px] items-center gap-3 px-5 py-1.5 text-left text-sm hover:bg-surface-2",
                isOpen && "bg-surface-3 hover:bg-surface-3",
              )}
            >
              <span className="font-mono text-xs text-fg-3">{formatClock(t.startMs).slice(0, 8)}</span>
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate text-fg">{t.rootName || "unnamed"}</span>
                {t.error && (
                  <span className="flex flex-none items-center gap-1 text-xs text-bad-soft" title="Has errors">
                    <CircleAlert className="size-3" aria-hidden />
                    {/* Beside an opened trace the name needs the room. */}
                    <span className="@max-[600px]:sr-only">Has errors</span>
                  </span>
                )}
              </span>
              <span className="flex min-w-0 items-center gap-1.5 text-fg-2">
                <span aria-hidden className="h-3 w-[3px] flex-none rounded-full" style={{ background: SERVICE_COLORS[service?.color ?? 9] }} />
                <span className="truncate">{service?.name ?? t.service}</span>
              </span>
              <span className="text-right text-xs text-fg-3">
                {t.spans} span{t.spans === 1 ? "" : "s"}
              </span>
              {t.running > 0 ? (
                <span className="flex items-center justify-end gap-1.5 text-xs text-warm">
                  <StatusMark status="starting" size={10} /> Running
                </span>
              ) : (
                <span className="text-right font-mono text-xs text-fg-2">{formatMs(Math.round(t.durationMs))}</span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function OpenedTrace({ trace, onClose }: { trace: TraceSummary; onClose: () => void }) {
  /** What was read, and how many spans the trace had then. */
  const [{ spans, total }, setRead] = useState<{ spans?: Span[]; total: number }>({ total: 0 });
  const [error, setError] = useState<string>();
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const id = trace.traceId;
  // Spans can hold whole prompts, so they are read again only when the summary says that something changed.
  useEffect(() => {
    let gone = false;
    api.otelSpans([id]).then(
      (read) => !gone && setRead((before) => ({ spans: mergeSpans(before.spans ?? [], read), total: trace.spans })),
      (e) => !gone && setError(String(e)),
    );
    return () => {
      gone = true;
    };
  }, [id, trace.revision, trace.spans]);

  return (
    <section
      onKeyDown={(e) => e.key === "Escape" && onClose()}
      className="flex min-h-0 min-w-0 flex-col border-t border-line @[860px]:border-t-0 @[860px]:border-l"
      aria-label="Opened trace"
    >
      <div className="flex h-11 flex-none items-center gap-2 border-b border-line pr-3 pl-4">
        <span className="truncate font-semibold">{trace.rootName || "unnamed"}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg-3 select-text">{id}</span>
        {/* The rest of the list can be long, so the keyboard would take many steps to get here. */}
        <IconButton label="Close trace" onClick={onClose} autoFocus>
          <X />
        </IconButton>
      </div>
      <div ref={setScroller} className="min-h-0 flex-1 overflow-y-auto">
        {spans?.length ? (
          <TraceView traceId={id} startMs={trace.startMs} spans={spans} total={total} scroller={scroller} />
        ) : error ? (
          <p className="px-4 py-3 text-sm text-bad-soft">Couldn't read this trace: {error}</p>
        ) : (
          spans && <p className="px-4 py-3 text-sm text-fg-3">This trace is no longer kept. Newer ones took its place.</p>
        )}
      </div>
    </section>
  );
}
