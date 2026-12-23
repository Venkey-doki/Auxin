/**
 * A step's OpenTelemetry spans as a waterfall: one row per span, nested under
 * its parent, with a bar on a shared time axis. Traces reached through a link
 * (a queue consumer's) follow under their own label.
 */
import { Link2 } from "lucide-react";
import { useMemo, useState } from "react";
import { cx } from "../components/ui";
import type { Span } from "../lib/api";
import { SERVICE_COLORS } from "../lib/util";
import { selectServices, serviceForSpan, useStore } from "../state/store";
import { contentOf } from "./ai";
import { Folded } from "./AiDetail";
import { formatMs } from "./parts";
import { spanRows, spanSummary } from "./spans";

const KIND_SHORT: Record<Span["kind"], string> = {
  unspecified: "",
  internal: "",
  server: "server",
  client: "client",
  producer: "publish",
  consumer: "consume",
};

/** What a span or something that happened in it says about itself. `hidden` are the names of what shows only when asked for. */
function Attributes({ of, hidden }: { of: [string, string][]; hidden: Set<string> }) {
  return of.map(([k, v]) => (
    <span key={k} className="flex gap-3">
      <span className="w-48 flex-none truncate text-fg-3">{k}</span>
      {hidden.has(k) || k === "exception.stacktrace" ? (
        <Folded label={hidden.has(k) ? "Hidden text" : "Stack trace"} text={v} />
      ) : (
        <span className="min-w-0 break-all whitespace-pre-wrap text-fg select-text">{v}</span>
      )}
    </span>
  ));
}

/** Every span, below the journey that they make up. */
export function AllSpans({ spans, traceId }: { spans: Span[]; traceId?: string }) {
  return (
    <>
      <div className="flex items-center gap-2 px-4 pt-2.5 pb-1 text-xs text-fg-3">
        <span className="font-semibold tracking-wider uppercase">All spans</span>
        <span>{spans.length} from OpenTelemetry · timings are measured</span>
      </div>
      <SpanWaterfall spans={spans} traceId={traceId} />
    </>
  );
}

export function SpanWaterfall({ spans, traceId }: { spans: Span[]; traceId?: string }) {
  const services = useStore(selectServices);
  const [open, setOpen] = useState<string | null>(null);
  const rows = useMemo(() => spanRows(spans, traceId ? [traceId] : []), [spans, traceId]);
  const t0 = Math.min(...spans.map((s) => s.startMs));
  const t1 = Math.max(...spans.map((s) => s.startMs + s.durationMs));
  const total = Math.max(1, t1 - t0);
  const colorOf = (name: string) => SERVICE_COLORS[serviceForSpan(services, name)?.color ?? 9];

  return (
    <div className="border-b border-line py-1.5" aria-label="OpenTelemetry spans">
      {rows.map(({ span: s, depth, linked }, i) => {
        const firstLinked = linked && !rows[i - 1]?.linked;
        const bad = s.status === "error";
        const summary = spanSummary(s);
        const isOpen = open === s.spanId;
        const hidden = isOpen ? contentOf(s) : null;
        const ms = s.inProgress ? t1 - s.startMs : s.durationMs;
        return (
          <div key={`${s.traceId}${s.spanId}`}>
            {firstLinked && (
              <div className="mx-4 mt-1.5 mb-1 flex items-center gap-1.5 border-t border-line pt-2 text-xs text-fg-3">
                {/* Those it led to as well as those that led to it, so this can't say which. The journey does. */}
                <Link2 className="size-3" aria-hidden /> Linked traces, connected to this one by messages
              </div>
            )}
            <button
              className={cx(
                "grid w-full grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_64px] items-center gap-3 px-4 py-0.5 text-left text-sm hover:bg-surface-2",
                isOpen && "bg-surface-2",
              )}
              onClick={() => setOpen(isOpen ? null : s.spanId)}
              aria-expanded={isOpen}
              title={s.statusMessage ?? undefined}
            >
              <span className="flex min-w-0 items-center gap-1.5" style={{ paddingLeft: depth * 14 }}>
                <span className="h-3 w-[3px] flex-none rounded-full" style={{ background: colorOf(s.service) }} aria-hidden />
                <span className={cx("truncate", bad ? "text-bad-soft" : "text-fg")}>{s.name}</span>
                {KIND_SHORT[s.kind] && <span className="flex-none font-mono text-2xs text-fg-3">{KIND_SHORT[s.kind]}</span>}
              </span>
              <span className="relative h-2 rounded-full bg-surface-3" aria-hidden>
                <span
                  className="absolute inset-y-0 rounded-full"
                  style={{
                    left: `${((s.startMs - t0) / total) * 100}%`,
                    width: `${Math.max(1, (ms / total) * 100)}%`,
                    background: bad ? "var(--color-bad)" : colorOf(s.service),
                  }}
                />
              </span>
              <span className={cx("text-right font-mono text-xs", bad ? "text-bad-soft" : "text-fg-3")}>
                {s.inProgress ? "running" : formatMs(Math.round(ms))}
              </span>
            </button>
            {isOpen && (
              <div className="mx-4 mb-1.5 grid gap-1 rounded-md bg-rail px-3 py-2 font-mono text-xs" style={{ marginLeft: 16 + depth * 14 }}>
                <span className="text-fg-2">
                  {s.service}
                  {summary && ` · ${summary}`}
                  {s.statusMessage && <span className="text-bad-soft"> · {s.statusMessage}</span>}
                </span>
                <Attributes of={s.attributes} hidden={hidden!} />
                {s.events?.map((e, i) => (
                  <div key={i} className="mt-1 grid gap-1 border-t border-line pt-1.5">
                    <span className="text-fg-2">
                      {e.name}
                      {e.timeMs >= s.startMs && <span className="text-fg-3"> · after {formatMs(Math.round(e.timeMs - s.startMs))}</span>}
                    </span>
                    <Attributes of={e.attributes} hidden={hidden!} />
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
