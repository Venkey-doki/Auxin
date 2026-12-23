/** Where a request's trail ends although its work went on: what is known about it, and the lines that continue it. */
import { ChevronRight, Copy, Unlink } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button, cx } from "../components/ui";
import { api, type Span } from "../lib/api";
import type { Service } from "../lib/types";
import { useTopology } from "../map/store";
import { selectServices, serviceForSpan, toast, useStore } from "../state/store";
import { traceHealth } from "../traces/health";
import { findGaps, isBefore, TAKES, type Gap } from "./gaps";
import { cacheCommand, type JourneyStep, type JourneyTarget } from "./journey";
import { reader } from "./spans";
import { resolveTarget } from "./targets";
import type { JourneyState } from "./watch";

interface Around {
  /** When each service's last spans arrived, by the name in them. Not known if the receiver didn't answer. */
  lastSeen?: Record<string, number>;
  /** Spans of workers that took an item from a Redis list. */
  taken: Span[];
}

/** How many of the latest traces to look through for such a worker. */
const RECENT = 200;

/** What the receiver knows beyond the request's own spans. */
async function lookAround(steps: JourneyStep[]): Promise<Around> {
  const lastSeen = await api.otelLastSeen();
  const pushes = steps.flatMap((s) => (s.kind === "cache" ? s.spans : [])).filter((s) => /push$/i.test(cacheCommand(reader(s)).command ?? ""));
  if (!pushes.length) return { lastSeen, taken: [] };
  const since = Math.min(...pushes.map((s) => s.startMs));
  const takers = (await api.otelRecent(RECENT)).filter((t) => TAKES.test(t.rootName) && !isBefore(t.startMs + t.durationMs, since));
  return { lastSeen, taken: takers.length ? await api.otelSpans(takers.map((t) => t.traceId)) : [] };
}

/** The gaps in a journey that is over. In a live one more steps may come, and one that was stopped is just cut short. */
export function useGaps(steps: JourneyStep[], state?: JourneyState): Gap[] {
  const isOver = state === "done" || state === "waiting";
  const services = useStore(selectServices);
  const runtime = useStore((s) => s.runtime);
  const { nodes, edges, known } = useTopology();
  const [found, setFound] = useState<Around>();
  useEffect(() => {
    if (!isOver) return;
    let gone = false;
    // Without an answer, the request's own spans can still tell of some gaps.
    void lookAround(steps)
      .catch((): Around => ({ taken: [] }))
      .then((around) => !gone && setFound(around));
    return () => {
      gone = true;
    };
  }, [steps, isOver]);

  return useMemo(() => {
    if (!isOver || !found) return [];
    const { lastSeen, taken } = found;
    const seen = new Map(Object.entries(lastSeen ?? {}).map(([name, at]) => [serviceForSpan(services, name)?.id, at]));
    const about = (what: (s: Service) => string) => Object.fromEntries(services.flatMap((s) => [s.name, s.spanName].map((name) => [name, what(s)])));
    const running = services.filter((s) => runtime[s.id]?.status === "running");
    const servicesAt = (target: JourneyTarget) => {
      if (target.kind === "external") return isLocal(target.host) ? running.filter((s) => (runtime[s.id].port ?? s.portHint) === target.port) : [];
      // Matched to removed nodes too, so what you removed isn't taken for another server of its kind.
      const key = resolveTarget(target, known);
      const users = new Set(edges.filter((e) => e.to === key).map((e) => e.from));
      const ids = new Set(nodes.filter((n) => users.has(n.key)).map((n) => n.service?.id));
      return running.filter((s) => ids.has(s.id));
    };
    return findGaps(steps, lastSeen ? about((s) => traceHealth(s, seen.get(s.id))) : {}, {
      kinds: about((s) => s.kind),
      outside: running.filter((s) => runtime[s.id].external).map((s) => s.name),
      servicesAt: (target) => servicesAt(target).map((s) => s.name),
      taken,
    });
  }, [isOver, steps, found, services, runtime, nodes, edges, known]);
}

const isLocal = (host = "") => /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[?::1\]?)$/i.test(host);

/** Stands under the step where the trail ends. The lines show when asked for, because one comes for the journey. */
export function GapNote({ gap, className, indent, open, onToggle }: GapNoteProps) {
  const { text, snippet } = gap;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(snippet!);
      toast("info", "Copied");
    } catch {
      toast("error", "Couldn't copy", "Select the lines and copy them yourself.");
    }
  };
  return (
    <div role="note">
      <div className={cx(className, "text-fg-2")}>
        <span className="grid h-[18px] place-items-center">
          <Unlink className="size-3 text-fg-3" aria-hidden />
        </span>
        <span className="col-start-3 -col-end-1" style={{ paddingLeft: indent }}>
          {text}{" "}
          {snippet && (
            <button className="inline-flex items-center gap-1 rounded font-medium whitespace-nowrap text-fg" onClick={onToggle} aria-expanded={open}>
              <ChevronRight className={cx("size-3 text-fg-3 transition-transform", open && "rotate-90")} aria-hidden />
              How to show it
            </button>
          )}
        </span>
      </div>
      {open && snippet && (
        <div className="border-y border-line bg-rail">
          <div className="flex items-center gap-2 px-4 pt-2 text-xs text-fg-3">
            <span className="flex-1 font-semibold tracking-wider uppercase">Lines to add</span>
            <Button size="sm" onClick={() => void copy()}>
              <Copy /> Copy
            </Button>
          </div>
          {/* In reach of the Tab key, so the keyboard can scroll it. */}
          <pre
            tabIndex={0}
            aria-label="Lines to add"
            className="overflow-x-auto px-4 pt-1 pb-2.5 font-mono text-sm leading-[18px] text-fg -outline-offset-2 select-text"
          >
            {snippet}
          </pre>
        </div>
      )}
    </div>
  );
}

interface GapNoteProps {
  gap: Gap;
  /** The columns of a step's row. */
  className: string;
  indent: number;
  open: boolean;
  onToggle: () => void;
}
