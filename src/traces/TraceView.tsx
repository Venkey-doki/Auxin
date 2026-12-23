import { SpanWaterfall } from "../flows/SpanWaterfall";
import type { Span } from "../lib/api";

/** An opened trace, shown the way a flow step shows its own. The one place to change when that changes. */
export function TraceView({ spans, traceId }: { spans: Span[]; traceId: string }) {
  return <SpanWaterfall spans={spans} traceId={traceId} />;
}
