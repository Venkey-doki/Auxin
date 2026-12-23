/**
 * A request's journey as it happens (docs/flows-spec.md §5.0): a row per step in plain words, under
 * the step that led to it, with its spans and what its service logged meanwhile one click away.
 * Once it's over, a note stands where the trail ends although the work went on (gaps.ts).
 */
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { ArrowUp, Check, ChevronRight, Ellipsis } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { StatusMark, useNow } from "../components/status";
import { cx } from "../components/ui";
import { formatClock, formatUptime, SERVICE_COLORS } from "../lib/util";
import { getLogs, useLogTick } from "../state/logs";
import { OUTPUT_ELSEWHERE, selectServices, serviceForSpan, useStore } from "../state/store";
import { tokenCounts } from "./ai";
import { AiDetail, rowText, tokensIn, USAGE_HELP, usageOf } from "./AiDetail";
import { GapNote, useGaps } from "./GapNote";
import type { JourneyStep } from "./journey";
import { formatMs } from "./parts";
import { SpanWaterfall } from "./SpanWaterfall";
import { useSteady } from "./steady";
import { levelOf } from "./trace";
import type { JourneyState } from "./watch";

export interface JourneyViewProps {
  /** What was asked for: "POST /orders". */
  title: ReactNode;
  steps: JourneyStep[];
  /** Whether more steps may come; none when that isn't known. */
  state?: JourneyState;
  /** The request hasn't been answered yet. */
  inFlight?: boolean;
  /** What there is to know about it as a whole, such as why listening ended before the work did. */
  note?: string;
  /** The element that scrolls. The journey comes first in the one child it has. */
  scroller: HTMLElement | null;
  /** The opened step, by a key that `onOpen` gave. */
  open: string | null;
  onOpen: (key: string | null) => void;
  /** Has the step that had the focus when its journey went away, for the next one to give it back. */
  focusRef?: RefObject<string | null>;
}

/** Row heights, known ahead so that rows never jump as they scroll into view. */
const ROW = 28;
const FAILED_ROW = 46;
/** A sentence on two lines. It can take more, and its lines do once they're opened. */
const GAP = 46;
/** The key of the row that something is in. */
const keyAt = (el: Element | null) => el?.closest<HTMLElement>("[data-key]")?.dataset.key ?? null;

export function JourneyView({ title, steps, state, inFlight = false, note, scroller, open, onOpen, focusRef }: JourneyViewProps) {
  const [known, setKnown] = useState(() => {
    // A late span may have taken over the step that had the focus, see rowKeys.
    const before = new Set(focusRef?.current ? [focusRef.current] : []);
    return { steps, keys: rowKeys(steps, before, open), added: [] as string[] };
  });
  let rows = known;
  if (steps !== known.steps) {
    const before = new Set(known.keys);
    const keys = rowKeys(steps, before, open);
    rows = { steps, keys, added: keys.filter((k) => !before.has(k)) };
    setKnown(rows);
  }
  const { keys } = rows;
  const gaps = useGaps(steps, state);
  const gapsAt = (i: number) => gaps.filter((g) => g.afterStepId === steps[i].id);
  // Kept here, because a row that scrolls out of view leaves the page.
  const [openGap, setOpenGap] = useState<string | null>(null);
  const held = useRef<Element>(null);
  // The step to go to: the one that had the focus when its journey went away, else the one that was open already.
  // That journey can also have been an earlier request's, which has none of these steps.
  const openBefore = useRef<string | null>(open);
  const goTo = () => [focusRef?.current, openBefore.current].find((key) => key && keys.includes(key));

  // Its functions can't be memoised by the React Compiler, which this app doesn't use.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virt = useVirtualizer({
    count: steps.length,
    getScrollElement: () => scroller,
    getItemKey: useCallback((i: number) => keys[i], [keys]),
    estimateSize: (i) => (steps[i].state === "error" ? FAILED_ROW : ROW) + gapsAt(i).length * GAP,
    // The header above the rows covers as much as it takes, so their place needs no correction.
    overscan: 10,
    // Two rows stay in the page out of view too. Many steps at once can push away the one that is held
    // in place, and then there'd be nothing to scroll back to. The other has the focus, or is to be gone to.
    rangeExtractor: (range) => {
      const kept = [keyAt(held.current), keyAt(document.activeElement) ?? goTo()].map((key) => keys.indexOf(key ?? ""));
      return [...new Set([...defaultRangeExtractor(range), ...kept.filter((i) => i >= 0)])].sort((a, b) => a - b);
    },
  });
  const drawn = virt.getVirtualItems();

  // Steps that came in out of sight, because the row being read was held in place.
  const [missed, setMissed] = useState<string[]>([]);
  // The list rounds heights, so with less than a pixel in view a row counts as out of view.
  const isAbove = (index: number, scrollTop: number) => virt.measurementsCache[index]?.end < scrollTop + 1;
  const first = virt.range?.startIndex ?? 0;
  const above = keys.slice(0, isAbove(first, virt.scrollOffset ?? 0) ? first + 1 : first).filter((k) => missed.includes(k)).length;
  const arrived = useRef<string[]>([]);
  useLayoutEffect(() => {
    // useSteady keeps rows in place; two at it would each correct the other.
    virt.shouldAdjustScrollPositionOnItemSizeChange = () => false;
    arrived.current = rows.added;
  }, [virt, rows]);
  useSteady(scroller, held, (pushed) => {
    const hidden = arrived.current.filter((k) => isAbove(keys.indexOf(k), scroller!.scrollTop));
    arrived.current = [];
    if (pushed > 0 && hidden.length) setMissed((m) => [...m, ...hidden]);
  });
  useEffect(() => {
    const seen = () => scroller!.scrollTop < 1 && setMissed([]);
    scroller?.addEventListener("scroll", seen);
    return () => scroller?.removeEventListener("scroll", seen);
  }, [scroller]);

  // The journey moves to another pane when the response comes. The focus and the opened step move with it.
  const header = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const key = goTo();
    const button = scroller && key && [...list.current!.children].find((r) => keyAt(r) === key)?.querySelector("button");
    if (!button) return;
    openBefore.current = null;
    // Only this pane goes to the step. The page may have been scrolled to another request meanwhile.
    if (key === focusRef?.current && document.activeElement === document.body) button.focus({ preventScroll: true });
    if (focusRef) focusRef.current = null;
    const { top, bottom } = button.getBoundingClientRect();
    if (bottom > scroller.getBoundingClientRect().bottom) scroller.scrollTop += top - header.current!.getBoundingClientRect().bottom;
  });
  useLayoutEffect(() => {
    const rowsEl = list.current!;
    return () => {
      if (focusRef && rowsEl.contains(document.activeElement)) focusRef.current = keyAt(document.activeElement);
    };
  }, [focusRef]);

  // A browser takes a row behind the header for one in view, so moving the focus up has to stop below it.
  useEffect(() => {
    const el = header.current!;
    const resized = new ResizeObserver(() => list.current!.style.setProperty("--header", `${Math.ceil(el.getBoundingClientRect().height)}px`));
    resized.observe(el);
    return () => resized.disconnect();
  }, []);

  const live = state === "live";
  // One that was over when it opened has nothing to announce.
  const [followed] = useState(live);
  return (
    <section aria-label="Journey" className="border-b border-line">
      <header ref={header} className="sticky top-0 z-10 border-b border-line bg-bg">
        {/* What doesn't fit beside the title goes on a line of its own. */}
        <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-0.5 px-4 py-1">
          <span className="min-w-0 flex-auto truncate font-mono text-xs text-fg-2">{title}</span>
          {above > 0 && (
            <button
              onClick={() => scroller?.scrollTo({ top: 0 })}
              className="flex h-5 flex-none animate-pop items-center gap-1 rounded-full bg-paper px-2 text-xs font-semibold text-ink hover:bg-paper-hi"
            >
              <ArrowUp className="size-3" aria-hidden /> {above} new {above > 1 ? "steps" : "step"} above
            </button>
          )}
          <Progress steps={steps} state={state} inFlight={inFlight} />
        </div>
        {note && <p className="px-4 pb-2 text-sm text-warm">{note}</p>}
        {followed && <Announcer text={spoken(steps, state, note)} />}
      </header>
      {!steps.length && <p className="px-4 py-2 text-sm text-fg-3">{noSteps(state)}</p>}
      {/* In normal flow between two paddings, so an opened row moves the ones below it at once. */}
      <div
        ref={list}
        role="list"
        className="**:scroll-mt-(--header)"
        style={{ paddingTop: drawn[0]?.start ?? 0, paddingBottom: virt.getTotalSize() - (drawn[drawn.length - 1]?.end ?? 0) }}
      >
        {drawn.map(({ key, index, start }, i) => (
          <div
            key={key}
            role="listitem"
            aria-setsize={steps.length}
            aria-posinset={index + 1}
            data-index={index}
            data-key={key}
            // Only a row that is kept out of view is apart from the others.
            style={{ marginTop: i ? start - drawn[i - 1].end : 0 }}
            ref={virt.measureElement}
          >
            <Row
              step={steps[index]}
              under={steps[index].kind === "agent" ? stepsUnder(steps, index) : NONE}
              repeated={steps[index - 1]?.service === steps[index].service}
              live={live}
              open={open === key}
              onToggle={() => onOpen(open === key ? null : (key as string))}
            />
            {gapsAt(index).map((gap) => {
              // Two under one step can read the same, but then their lines differ.
              const id = `${key} ${gap.text} ${gap.snippet}`;
              return (
                <GapNote
                  key={id}
                  gap={gap}
                  className={COLUMNS}
                  indent={indentOf(steps[index])}
                  open={openGap === id}
                  onToggle={() => setOpenGap((was) => (was === id ? null : id))}
                />
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * A key for each step: a span in it that named a row before, else its own id. A late span can take
 * over a step (the far end of a call) or fold several into one, and a row with a new key would lose
 * its focus and what's open in it. A span is in one step only, so no two get the same key.
 */
function rowKeys(steps: JourneyStep[], before: Set<string>, open: string | null): string[] {
  return steps.map((step) => {
    // As journey.ts names a step after its main span.
    const spans = step.spans.map((s) => `${s.traceId}:${s.spanId}`);
    return spans.find((k) => k === open) ?? spans.find((k) => before.has(k)) ?? step.id;
  });
}

/* ---------- header ---------- */

const isUnread = (s: JourneyStep) => s.kind === "wait" && s.state === "running";

/** All spans so far can be another request's work, say of a worker that read this one's message meanwhile. */
const noSteps = (state?: JourneyState) => (state === "live" ? "No steps of this request yet." : "No steps of this request.");

/** From the first step to the end of the last one that ended. */
const tookMs = (steps: JourneyStep[]) => Math.max(...steps.map((s) => s.endMs ?? s.startMs)) - steps[0].startMs;
const took = (ms: number) => (ms < 1 ? "<1ms" : formatMs(Math.round(ms)));
/** How long it took. It isn't called finished while a message still lies unread. */
const outcome = (steps: JourneyStep[], state?: JourneyState) =>
  steps.length ? `${state === "done" && !steps.some((s) => s.state === "running") ? "Finished in " : ""}${took(tookMs(steps))}` : "";
/** A step that failed may have been tried again since, so this says nothing about the request. */
const failures = (steps: JourneyStep[]) => {
  const n = steps.filter((s) => s.state === "error").length;
  return n ? `${n} ${n > 1 ? "steps" : "step"} failed` : "";
};

function Progress({ steps, state, inFlight }: { steps: JourneyStep[]; state?: JourneyState; inFlight: boolean }) {
  const failed = failures(steps);
  const usage = usageOf(steps);
  const working = inFlight || steps.some((s) => s.state === "running" && !isUnread(s));
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-sm text-fg-3">
      {state === "live" && <StatusMark status="starting" size={10} className="text-warm" />}
      <span title={state === "live" ? "Collecting steps until this request's work goes quiet" : undefined}>
        {state === "live" && working ? (
          <>
            Still running
            {steps.length > 0 && (
              <>
                {" · "}
                <Elapsed since={steps[0].startMs} />
              </>
            )}
          </>
        ) : state === "live" ? (
          `Still listening${steps.length ? ` · ${outcome(steps)} so far` : ""}`
        ) : (
          outcome(steps, state)
        )}
        {usage && <span title={USAGE_HELP}> · {usage}</span>}
        {failed && (
          <>
            {" · "}
            <span className="text-bad-soft">{failed}</span>
          </>
        )}
      </span>
    </span>
  );
}

function Elapsed({ since }: { since: number }) {
  const ms = Math.max(0, useNow(100) - since);
  return <span className="tabular-nums">{ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : formatUptime(ms)}</span>;
}

function spoken(steps: JourneyStep[], state: JourneyState | undefined, note: string | undefined): string {
  if (!steps.length) return note ?? noSteps(state);
  const count = `${steps.length} ${steps.length > 1 ? "steps" : "step"}`;
  if (state !== "live") return [note ?? outcome(steps, state), count, failures(steps)].filter(Boolean).join(", ");
  const last = steps.reduce((a, b) => (b.startMs >= a.startMs ? b : a));
  const failed = last.state === "error" ? `, failed${last.error ? `: ${last.error}` : ""}` : "";
  return `${count} so far. Latest: ${isUnread(last) ? "" : `${last.service}, `}${textOf(last)}${failed}`;
}

/** Tells a screen reader how it's going, at most every other second. */
function Announcer({ text }: { text: string }) {
  const [said, setSaid] = useState("");
  const latest = useRef(text);
  useEffect(() => {
    latest.current = text;
  });
  const waiting = text !== said;
  useEffect(() => {
    if (!waiting) return;
    const t = window.setTimeout(() => setSaid(latest.current), 2000);
    return () => window.clearTimeout(t);
  }, [waiting]);
  return (
    <p role="status" aria-live="polite" className="sr-only">
      {said}
    </p>
  );
}

/* ---------- steps ---------- */

/** A message can lie unread far below the step that sent it, so it says which queue it's in. */
const textOf = (s: JourneyStep) => (isUnread(s) && s.target ? `"${s.target.label}": ${s.text}` : s.text);

/** What a step led to: the steps after it, until one that isn't deeper. */
function stepsUnder(steps: JourneyStep[], index: number): JourneyStep[] {
  const end = steps.findIndex((s, i) => i > index && s.depth <= steps[index].depth);
  return steps.slice(index + 1, end < 0 ? undefined : end);
}
const NONE: JourneyStep[] = [];

const INDENT = 12;
const MAX_INDENT = 8 * INDENT;
const indentOf = (s: JourneyStep) => Math.min(s.depth * INDENT, MAX_INDENT);
/** Mark, service, text, time, arrow. */
const COLUMNS = "grid w-full grid-cols-[14px_minmax(0,104px)_minmax(0,1fr)_auto_12px] items-start gap-2 px-4 py-[5px] text-left text-sm leading-[18px]";

interface RowProps {
  step: JourneyStep;
  /** What an agent did. Empty for other steps. */
  under: JourneyStep[];
  repeated: boolean;
  live: boolean;
  open: boolean;
  onToggle: () => void;
}

function Row({ step, under, repeated, live, open, onToggle }: RowProps) {
  const service = serviceForSpan(useStore(selectServices), step.service);
  const failed = step.state === "error";
  const running = step.state === "running";
  const pause = step.kind === "wait";
  const name = service?.name ?? step.service;
  const text = step.ai ? rowText(step, step.ai) : textOf(step);
  const tokens = step.kind === "agent" ? tokensIn(under) : step.kind === "model" && step.ai ? tokenCounts(step.ai) : "";
  const line = (
    <>
      <Mark step={step} live={live} />
      <span className="flex h-[18px] min-w-0 items-center gap-1.5">
        {!pause && (
          <>
            <span className="h-3 w-[3px] flex-none rounded-full" style={{ background: SERVICE_COLORS[service?.color ?? 9] }} aria-hidden />
            <span className={cx("truncate", repeated ? "text-fg-3" : "text-fg")} title={name}>
              {name}
            </span>
          </>
        )}
      </span>
      <span className="min-w-0" style={{ paddingLeft: indentOf(step) }}>
        <span className="flex items-baseline gap-2">
          <span className={cx("min-w-0", !open && "truncate", pause ? (running ? "text-warm" : "text-fg-3") : "text-fg")} title={text}>
            {text}
          </span>
          {step.count > 1 && <span className="flex-none font-mono text-xs text-fg-3">× {step.count.toLocaleString("en-US")}</span>}
          {running && !pause && <span className={cx("flex-none", live ? "text-warm" : "text-fg-3")}>{live ? "working on it…" : "not finished"}</span>}
        </span>
        {failed && (
          <span className={cx("block text-bad-soft", !open && "truncate")} title={step.error}>
            Failed{step.error && `: ${step.error}`}
          </span>
        )}
      </span>
      {/* A fixed height, because two fonts on one line would make the row higher. */}
      <span className="h-[18px] text-right font-mono text-xs leading-[18px] text-fg-3 tabular-nums">
        {tokens && (
          <span className="mr-3 font-sans" title={step.kind === "agent" ? USAGE_HELP : undefined}>
            {tokens}
          </span>
        )}
        {step.endMs === null ? live && <Elapsed since={step.startMs} /> : !pause && took(step.endMs - step.startMs)}
      </span>
    </>
  );
  if (pause) return <div className={COLUMNS}>{line}</div>;
  return (
    <>
      <button className={cx(COLUMNS, "-outline-offset-2 hover:bg-surface-2", open && "bg-surface-2")} onClick={onToggle} aria-expanded={open}>
        {line}
        <ChevronRight className={cx("mt-[3px] size-3 text-fg-3 transition-transform", open && "rotate-90")} aria-hidden />
      </button>
      {open && <Details step={step} under={under} />}
    </>
  );
}

function Mark({ step, live }: { step: JourneyStep; live: boolean }) {
  const center = (icon: ReactNode) => <span className="grid h-[18px] place-items-center">{icon}</span>;
  if (step.state === "running") return center(<StatusMark status={live ? "starting" : "stopped"} size={11} className={live ? "text-warm" : "text-idle"} />);
  if (step.kind === "wait") return center(<Ellipsis className="size-3 text-fg-3" aria-hidden />);
  if (step.state === "error") return center(<StatusMark status="crashed" size={11} className="text-bad" />);
  return center(
    <>
      <Check className="size-3 text-ok" strokeWidth={3} aria-hidden />
      <span className="sr-only">Done</span>
    </>,
  );
}

/* ---------- an opened step ---------- */

const MAX_SPANS = 100;
const MAX_LINES = 200;
/** Lines get their time when Auxin reads them, so a few ms after they were written. */
const AROUND_MS = 50;

/** The spans behind a step, and what its service logged while it ran. */
function Details({ step, under }: Pick<RowProps, "step" | "under">) {
  const service = serviceForSpan(useStore(selectServices), step.service);
  const run = useStore((s) => (service ? s.runtime[service.id] : undefined));
  useLogTick((s) => (service ? s.perService[service.id] : 0));
  const logged = service ? getLogs(service.id) : [];
  const lines = logged.filter((l) => l.stream !== "system" && l.ts >= step.startMs - AROUND_MS && l.ts <= (step.endMs ?? Infinity) + AROUND_MS);
  // How each run began is in the log too, and one outside Auxin has nothing else there.
  const began = logged.filter((l) => l.stream === "system" && l.ts <= step.startMs && (l.plain.startsWith("$ ") || l.plain === OUTPUT_ELSEWHERE)).pop();
  const isElsewhere = began ? began.plain === OUTPUT_ELSEWHERE : run?.external;
  const label = (text: string, more: string) => (
    <div className="flex items-center gap-2 px-4 pt-2 pb-1 text-xs text-fg-3">
      <span className="font-semibold tracking-wider uppercase">{text}</span> {more}
    </div>
  );
  return (
    <div className="border-y border-line bg-rail">
      <AiDetail step={step} under={under} />
      {label("Spans", step.spans.length > MAX_SPANS ? `First ${MAX_SPANS} of ${step.spans.length.toLocaleString("en-US")} spans` : "")}
      <SpanWaterfall spans={step.spans.slice(0, MAX_SPANS)} traceId={step.spans[0]?.traceId} />
      {label("Log lines", lines.length > MAX_LINES ? `First ${MAX_LINES} of ${lines.length.toLocaleString("en-US")} lines` : "")}
      {lines.length ? (
        <div className="pb-2 font-mono text-sm leading-[18px] select-text">
          {lines.slice(0, MAX_LINES).map((l) => (
            <div key={l.seq} className={cx("flex gap-3 px-4", levelOf(l) === "error" && "bg-bad/[0.08]")}>
              <span className="flex-none text-fg-3 tabular-nums">{formatClock(l.ts)}</span>
              <span className={cx("min-w-0 break-all whitespace-pre-wrap", levelOf(l) === "error" ? "text-bad-soft" : "text-fg")}>{l.plain}</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="px-4 pb-2.5 text-sm text-fg-3">
          {!service
            ? `No service here is called ${step.service}, so its log lines aren't known.`
            : isElsewhere
              ? OUTPUT_ELSEWHERE
              : run || logged.length
                ? `${service.name} logged nothing at this time.`
                : `Start ${service.name} from Auxin to see its log lines here.`}
        </p>
      )}
    </div>
  );
}
