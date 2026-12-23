/** Whether a service's traces reach Auxin, in words. */
import { ArrowUpRight, CircleCheck, CircleDashed, CircleOff, CircleSlash, type LucideIcon } from "lucide-react";
import { useMemo } from "react";
import { useNow } from "../components/status";
import { cx } from "../components/ui";
import { api } from "../lib/api";
import type { Service } from "../lib/types";
import { formatUptime, SERVICE_COLORS } from "../lib/util";
import { navigate, selectServices, serviceForSpan, useStore } from "../state/store";
import { usePolled } from "./poll";

export type Health = "receiving" | "set-up" | "elsewhere" | "off" | "none";

const HEALTH: Record<Health, { icon: LucideIcon; tone: string; label: string; hint: string }> = {
  receiving: { icon: CircleCheck, tone: "text-ok", label: "Receiving traces", hint: "" },
  "set-up": {
    icon: CircleDashed,
    tone: "text-fg-2",
    label: "Set up, nothing received yet",
    hint: "Start it from Auxin, then use it.",
  },
  elsewhere: { icon: ArrowUpRight, tone: "text-fg-2", label: "Sends traces somewhere else", hint: "To see them here, turn on the switch in its settings." },
  off: { icon: CircleOff, tone: "text-fg-3", label: "Turned off in Auxin", hint: "To see them here, turn on the switch in its settings." },
  none: { icon: CircleSlash, tone: "text-fg-3", label: "No OpenTelemetry found", hint: "If it has an SDK, turn on the switch in its settings." },
};

/** Spans that came in say more than what its files and settings do. */
export function traceHealth(s: Service, seen: number | undefined): Health {
  if (seen) return "receiving";
  if (s.sendTraces || s.langfuse === "receive" || s.langfuse === "proxy") return "set-up";
  if (s.otelEndpoint || s.langfuse === "own") return "elsewhere";
  return s.otel ? "off" : "none";
}

const readLastSeen = () => api.otelLastSeen();
/** Test runs and one-off jobs can each send a name of their own. */
const STRANGERS_SHOWN = 10;

/** When each service's last spans arrived, by its id, and the names in spans that belong to no service here. */
function useLastSeen(services: Service[]) {
  const lastSeen = usePolled(readLastSeen);
  return useMemo(() => {
    if (!lastSeen) return undefined;
    const seen = new Map<string, number>();
    const strangers: string[] = [];
    // The latest first: that is the service someone just started and is looking for.
    for (const [name, at] of Object.entries(lastSeen).sort((a, b) => b[1] - a[1])) {
      const id = serviceForSpan(services, name)?.id;
      if (id) seen.set(id, Math.max(at, seen.get(id) ?? 0));
      else strangers.push(name);
    }
    // In a fixed order, or they would change places on every read.
    return { seen, strangers: strangers.slice(0, STRANGERS_SHOWN).sort(), more: strangers.length - STRANGERS_SHOWN };
  }, [lastSeen, services]);
}

function HealthMark({ service, seen, now }: { service: Service; seen: number | undefined; now: number }) {
  const { icon: Icon, tone, label } = HEALTH[traceHealth(service, seen)];
  return (
    <span className="flex items-center gap-1.5 text-sm text-fg-2">
      <Icon className={cx("size-3.5 flex-none", tone)} aria-hidden />
      {label}
      {seen && <span className="text-fg-3">· last {formatUptime(now - seen)} ago</span>}
    </span>
  );
}

/** One service's line, for its settings. */
export function TraceHealth({ service }: { service: Service }) {
  const services = useStore(selectServices);
  const last = useLastSeen(services);
  const now = useNow();
  return last && <HealthMark service={service} seen={last.seen.get(service.id)} now={now} />;
}

/** Every service in the workspace. */
export function ServicesHealth({ port }: { port: number }) {
  const services = useStore(selectServices);
  const last = useLastSeen(services);
  const now = useNow();
  if (!last) return null;
  return (
    <div className="mx-auto w-full max-w-[720px] px-5 py-4">
      {services.map((s) => (
        <button
          key={s.id}
          data-service={s.id}
          onClick={() => navigate({ type: "service", id: s.id })}
          className="flex w-full items-start gap-2.5 border-b border-line px-2 py-2.5 text-left hover:bg-surface-2"
        >
          <span aria-hidden className="mt-[3px] h-3 w-[3px] flex-none rounded-full" style={{ background: SERVICE_COLORS[s.color] }} />
          <span className="min-w-0 flex-1 truncate font-medium">{s.name}</span>
          <span className="grid w-[330px] flex-none gap-0.5">
            <HealthMark service={s} seen={last.seen.get(s.id)} now={now} />
            <span className="pl-5 text-xs text-fg-3 empty:hidden">{HEALTH[traceHealth(s, last.seen.get(s.id))].hint}</span>
          </span>
        </button>
      ))}
      <p className="px-2 pt-3 text-sm text-fg-3">
        {last.strangers.length > 0 && (
          <>
            Traces also came from <span className="font-mono text-fg-2 select-text">{last.strangers.join(", ")}</span>
            {last.more > 0 && ` and ${last.more} more`}, which no service here is called.{" "}
          </>
        )}
        Anything else on this computer can send traces here too, with OTLP over HTTP to{" "}
        <span className="font-mono text-fg-2 select-text">http://127.0.0.1:{port}</span>.
      </p>
    </div>
  );
}
