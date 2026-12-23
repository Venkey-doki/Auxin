import { useMemo, useState } from "react";
import { buildJourney } from "../flows/journey";
import { JourneyView } from "../flows/JourneyView";
import { AllSpans } from "../flows/SpanWaterfall";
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

/** An opened trace, shown the way a flow step shows its own. */
export function TraceView({ traceId, startMs, spans, total, scroller }: TraceViewProps) {
  const [open, setOpen] = useState<string | null>(null);
  const steps = useMemo(() => buildJourney(spans, [traceId]), [spans, traceId]);
  return (
    <div>
      <JourneyView
        title={new Date(startMs).toLocaleString()}
        steps={steps}
        // Nothing says that no more will come, so it's never "done". A message that nobody reads doesn't keep it going.
        state={spans.some((s) => s.inProgress) ? "live" : undefined}
        note={total > spans.length ? `Shows ${spans.length} of ${total} spans. Failed work is the last to be left out.` : undefined}
        scroller={scroller}
        open={open}
        onOpen={setOpen}
      />
      <AllSpans spans={spans} traceId={traceId} />
    </div>
  );
}
