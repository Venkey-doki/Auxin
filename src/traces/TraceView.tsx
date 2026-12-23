import { useEffect, useMemo, useState } from "react";
import { buildJourney } from "../flows/journey";
import { JourneyView } from "../flows/JourneyView";
import { AllSpans } from "../flows/SpanWaterfall";
import { WATCH } from "../flows/watch";
import type { Span } from "../lib/api";

interface TraceViewProps {
  traceId: string;
  /** When it began. */
  startMs: number;
  spans: Span[];
  /** How many spans it has in all. */
  total: number;
  /** The element that scrolls, of which this is the only child. */
  scroller: HTMLElement | null;
}

/**
 * When a trace seems to be over: SDKs hold a span for up to 5 s after it ended, and then nothing may come for as long as
 * a flow waits. Never while the parent of a span is missing, because spans come once they end, so that one is still open.
 * Only the parent of a request or message can be in a program that sends no traces, such as a browser.
 */
function overAt(spans: Span[]): number | undefined {
  const here = new Set(spans.map((s) => s.spanId));
  if (spans.some((s) => s.parentSpanId && !here.has(s.parentSpanId) && s.kind !== "server" && s.kind !== "consumer")) return undefined;
  return Math.max(...spans.map((s) => s.startMs + s.durationMs)) + 5000 + WATCH.quietMs;
}

/** An opened trace, shown the way a flow step shows its own. */
export function TraceView({ traceId, startMs, spans, total, scroller }: TraceViewProps) {
  const [open, setOpen] = useState<string | null>(null);
  const steps = useMemo(() => buildJourney(spans, [traceId]), [spans, traceId]);
  const ends = useMemo(() => overAt(spans), [spans]);
  const [ended, setEnded] = useState<number | null>(null);
  useEffect(() => {
    if (ends === undefined) return;
    const t = window.setTimeout(() => setEnded(ends), ends - Date.now());
    return () => window.clearTimeout(t);
  }, [ends]);
  // A message that nobody reads doesn't keep it going.
  const state = spans.some((s) => s.inProgress) ? "live" : ended === ends ? "done" : undefined;
  return (
    <div>
      <JourneyView
        title={new Date(startMs).toLocaleString()}
        steps={steps}
        state={state}
        note={total > spans.length ? `Shows ${spans.length} of ${total} spans. Failed work is the last to be left out.` : undefined}
        scroller={scroller}
        open={open}
        onOpen={setOpen}
      />
      <AllSpans spans={spans} traceId={traceId} />
    </div>
  );
}
