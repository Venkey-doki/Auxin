import { ArrowDown, ArrowUp, CornerLeftUp, GripVertical, X, type LucideIcon } from "lucide-react";
import { useId, useState } from "react";
import type { Group, ReadyRule, Service } from "../lib/types";
import { SERVICE_COLORS } from "../lib/util";
import { normalizeStages } from "../state/launch";
import { isCompose } from "../state/ports";
import { activeWorkspace, expectedPort, selectServices, setOverride, updateGroup, useStore } from "../state/store";
import { TBtn } from "./Ticket";
import { cx, IconButton, inputClass, Seg, SegButton } from "./ui";

/** Side panel of a group: the order its services start in, and when each counts as ready. */
export function StartOrder({ group, onClose }: { group: Group; onClose: () => void }) {
  const known = useStore(selectServices);
  const starting = useStore((s) => group.id in s.launches);
  // "Together" drops the order; pressing it by mistake shouldn't cost one made by hand.
  const [dropped, setDropped] = useState<string[][]>();
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [said, setSaid] = useState("");

  const services = new Map(known.map((s) => [s.id, s]));
  const serviceIds = group.serviceIds.filter((id) => services.has(id));
  const stages = normalizeStages({ ...group, serviceIds });
  const inOrder = !!group.stages;
  const save = (next?: string[][]) => updateGroup(group.id, { stages: next });

  const stageOf = (id: string | null) => stages.findIndex((ids) => ids.some((x) => x === id));
  const move = (id: string, next: string[][]) => {
    save(next);
    setSaid(`${services.get(id)!.name} is now ${next.findIndex((ids) => ids.includes(id)) + 1} of ${next.length}`);
  };
  const from = stageOf(dragId);
  const over = stageOf(overId);
  const drop = () => {
    if (dragId && over >= 0 && from !== over) move(dragId, placeAlone(stages, dragId, from < over ? over + 1 : over));
  };

  const card = (id: string, i: number, n: number) => {
    const service = services.get(id)!;
    const { name } = service;
    const size = stages[i].length;
    const last = n === size - 1;
    const start = i === 0 && n === 0;
    const end = last && i === stages.length - 1;
    // One that shares its stage leaves it first; one on its own passes the next stage.
    const alone = size === 1 ? 1 : 0;
    const before = stages[i - 1]?.map((x) => services.get(x)!.name).join(", ");
    return (
      <li
        key={id}
        className={cx("relative pb-2", inOrder && "pl-9", dragId === id && "opacity-50")}
        onDragOver={(e) => {
          if (!dragId) return;
          e.preventDefault();
          setOverId(id);
        }}
        onDrop={drop}
      >
        {inOrder && !(start && end) && (
          <span className={cx("absolute left-3 w-px bg-line-strong", start ? "top-4" : "top-0", end ? "h-4" : "bottom-0")} aria-hidden />
        )}
        {inOrder && n > 0 && <span className="absolute top-4 left-3 h-px w-6 bg-line-strong" aria-hidden />}
        {inOrder && n === 0 && (
          <span
            className="absolute top-1 left-0 grid size-6 place-items-center rounded-full border border-line-strong bg-surface font-mono text-xs font-semibold text-fg-2"
            aria-hidden
          >
            {i + 1}
          </span>
        )}
        {i === over && from >= 0 && ((from > over && n === 0) || (from < over && last)) && (
          <span className={cx("absolute right-0 left-9 h-0.5 rounded-full bg-paper", from > over ? "-top-[5px]" : "bottom-[3px]")} aria-hidden />
        )}
        <div className="overflow-hidden rounded-md border border-line">
          <div
            className={cx("on-paper flex h-8 items-center gap-2 bg-paper pr-1 pl-2.5 text-ink", inOrder && "cursor-grab active:cursor-grabbing")}
            draggable={inOrder}
            onDragStart={() => setDragId(id)}
            onDragEnd={() => {
              setDragId(null);
              setOverId(null);
            }}
          >
            {inOrder && <GripVertical className="-mx-1 size-3.5 flex-none text-ink-2" aria-hidden />}
            <span className="h-4 w-[3px] flex-none rounded-full" style={{ background: SERVICE_COLORS[service.color] }} aria-hidden />
            <strong className="min-w-0 flex-1 truncate text-base font-bold tracking-tight" title={name}>
              {inOrder && <span className="sr-only">{i + 1} </span>}
              {name}
            </strong>
            {inOrder && (
              <span className="flex flex-none items-center">
                <CardButton
                  icon={CornerLeftUp}
                  label={`Start ${name} at the same time as ${before ?? "the previous"}`}
                  run={i > 0 && (() => move(id, joinStage(stages, id, i - 1)))}
                />
                <CardButton icon={ArrowUp} label={`Move ${name} up`} run={i >= alone && (() => move(id, placeAlone(stages, id, i - alone)))} />
                <CardButton
                  icon={ArrowDown}
                  label={`Move ${name} down`}
                  run={i + alone < stages.length && (() => move(id, placeAlone(stages, id, i + 1 + alone)))}
                />
              </span>
            )}
          </div>
          <div className="p-2.5">
            <ReadyWhen service={service} />
          </div>
        </div>
      </li>
    );
  };

  return (
    <aside className="flex w-[380px] flex-none flex-col border-l border-line bg-surface" aria-label="Start order">
      <div className="flex h-11 flex-none items-center border-b border-line pr-2 pl-4">
        <span className="flex-1 font-semibold">Start order</span>
        <IconButton label="Close start order" onClick={onClose}>
          <X />
        </IconButton>
      </div>
      {!stages.length ? (
        <p className="p-4 text-sm text-fg-3">Add services to this group first.</p>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <Seg label="How services start">
            <SegButton
              autoFocus={!inOrder}
              active={!inOrder}
              onClick={() => {
                if (inOrder) setDropped(stages);
                save();
              }}
            >
              Together
            </SegButton>
            <SegButton
              autoFocus={inOrder}
              active={inOrder}
              onClick={() => inOrder || save(dropped ? normalizeStages({ ...group, serviceIds, stages: dropped }) : serviceIds.map((id) => [id]))}
            >
              In order
            </SegButton>
          </Seg>
          <p className="mt-2 mb-4 text-sm text-fg-3">
            {inOrder ? "Each number starts once everything above it is ready." : "Everything starts at the same moment."}
            {starting && " The start under way keeps the order and rules it began with."}
          </p>
          {/* One flat list, so a service keeps its row, and the focus in it, when it changes stage. */}
          <ul>{stages.flatMap((ids, i) => ids.map((id, n) => card(id, i, n)))}</ul>
          <span role="status" className="sr-only">
            {said}
          </span>
        </div>
      )}
    </aside>
  );
}

/** Stays focusable when there's nothing to do, so moving a service to either end doesn't lose the focus. */
function CardButton({ icon: Icon, label, run }: { icon: LucideIcon; label: string; run: false | (() => void) }) {
  return (
    <TBtn
      className="aria-disabled:pointer-events-none aria-disabled:opacity-40"
      title={label}
      aria-label={label}
      aria-disabled={!run}
      onClick={() => run && run()}
    >
      <Icon />
    </TBtn>
  );
}

/** Gives the service a stage of its own, in front of the one now at `at`. */
function placeAlone(stages: string[][], id: string, at: number): string[][] {
  const rest = stages.map((ids) => ids.filter((x) => x !== id));
  return [...rest.slice(0, at), [id], ...rest.slice(at)].filter((ids) => ids.length);
}

function joinStage(stages: string[][], id: string, at: number): string[][] {
  return stages.map((ids, i) => [...ids.filter((x) => x !== id), ...(i === at ? [id] : [])]).filter((ids) => ids.length);
}

/* ---------- when a service counts as ready ---------- */

const AUTO: ReadyRule = { kind: "auto" };

const RULES: Record<ReadyRule["kind"], string> = {
  auto: "automatic",
  port: "port is open",
  log: "log says",
  delay: "time is up",
  exit: "finished",
};

/** The rule as typed: `value` is the port, the text or the seconds. */
interface Draft {
  kind: ReadyRule["kind"];
  value: string;
}

function toDraft(rule: ReadyRule): Draft {
  const value = rule.kind === "port" ? rule.port : rule.kind === "log" ? rule.text : rule.kind === "delay" ? rule.ms / 1000 : "";
  return { kind: rule.kind, value: String(value) };
}

/** What's still needed when the draft isn't a rule yet. */
function toRule(draft: Draft): ReadyRule | { needs: string } {
  const value = draft.value.trim();
  const n = Number(value);
  switch (draft.kind) {
    case "port":
      return Number.isInteger(n) && n >= 1 && n <= 65535 ? { kind: "port", port: n } : { needs: "a port from 1 to 65535" };
    case "log":
      return value ? { kind: "log", text: value } : { needs: "the text to look for" };
    case "delay":
      return value && n >= 0 && Number.isFinite(n) ? { kind: "delay", ms: Math.round(n * 1000) } : { needs: "a number of seconds" };
    default:
      return { kind: draft.kind };
  }
}

/** When a group's start counts this service as ready; the same rule shows in its groups and on its own page. */
export function ReadyWhen({ service }: { service: Service }) {
  const { id, name } = service;
  const rule = useStore((s) => activeWorkspace(s)?.overrides[id]?.ready ?? AUTO);
  const port = useStore(() => expectedPort(service));
  const noteId = useId();

  const [draft, setDraft] = useState(() => toDraft(rule));
  // A saved rule (here, or by a reset) replaces the draft.
  const [savedRule, setSavedRule] = useState(rule);
  if (savedRule !== rule) {
    setSavedRule(rule);
    setDraft(toDraft(rule));
  }

  const next = toRule(draft);
  const save = (r: ReturnType<typeof toRule>) => "kind" in r && setOverride(id, { ready: r.kind === "auto" ? undefined : r });
  const pick = (kind: Draft["kind"]) => {
    const picked = { kind, value: kind === "port" ? String(port ?? "") : kind === "delay" ? "5" : "" };
    setDraft(picked);
    save(toRule(picked));
  };
  const input = {
    className: cx(inputClass, "font-mono text-sm"),
    value: draft.value,
    spellCheck: false,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDraft({ ...draft, value: e.target.value }),
    onBlur: () => save(next),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter") save(next);
      if (e.key === "Escape") setDraft(toDraft(rule));
    },
    "aria-invalid": "needs" in next,
    "aria-describedby": "needs" in next ? noteId : undefined,
  };

  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-center gap-2 text-sm text-fg-2">
        <span aria-hidden>Ready when</span>
        <select
          className="h-8 w-28 appearance-none rounded-md border border-line-strong bg-rail pl-2.5 text-sm text-fg"
          aria-label={`${name} is ready when`}
          value={draft.kind}
          onChange={(e) => pick(e.target.value as Draft["kind"])}
        >
          {Object.entries(RULES).map(([kind, label]) => (
            <option key={kind} value={kind}>
              {label}
            </option>
          ))}
        </select>
        {draft.kind === "auto" && (
          <span className="text-fg-3">{isCompose(service.command) ? "containers running" : port != null ? `port ${port}` : "up for 2 s"}</span>
        )}
        {draft.kind === "port" && (
          <span className="w-16">
            <input {...input} inputMode="numeric" aria-label={`${name}'s port`} />
          </span>
        )}
        {draft.kind === "log" && (
          <span className="min-w-40 flex-1">
            <input {...input} placeholder="e.g. listening" aria-label={`Text in ${name}'s log`} />
          </span>
        )}
        {draft.kind === "delay" && (
          <>
            <span className="w-14">
              <input {...input} inputMode="decimal" aria-label={`Seconds to wait for ${name}`} />
            </span>
            s
          </>
        )}
      </div>
      {"needs" in next && (
        <span id={noteId} className="text-sm text-warm">
          Not saved yet: enter {next.needs}.
        </span>
      )}
    </div>
  );
}
