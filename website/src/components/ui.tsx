/**
 * The app's vocabulary for the web: stamps, status marks, identity bars, ticket
 * buttons (on paper) and steel buttons. Same tokens as the app (src/theme.css).
 */
import { Check, Copy } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Link } from "react-router";

/** The site's one ease: a fast start that settles. */
export const EASE = [0.16, 1, 0.3, 1] as const;

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export type State = "running" | "starting" | "stopped" | "crashed";

const INK: Record<State, string> = { running: "text-ok-ink", starting: "text-warm-ink", stopped: "text-idle-ink", crashed: "text-bad-ink" };
const HUE: Record<State, string> = { running: "text-ok", starting: "text-warm", stopped: "text-idle", crashed: "text-bad" };

/** State carried by shape as well as hue: solid, dashed ring, hollow ring, struck ring. */
export function StatusMark({ state, size = 9, className }: { state: State; size?: number; className?: string }) {
  const c = size / 2;
  const r = size / 2 - 1;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden
      className={cx("flex-none", state === "starting" && "animate-spin-slow", className)}
    >
      {state === "running" && <circle cx={c} cy={c} r={r} fill="currentColor" />}
      {state === "starting" && <circle cx={c} cy={c} r={r - 0.5} fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="2.4 1.8" />}
      {state === "stopped" && <circle cx={c} cy={c} r={r - 0.5} fill="none" stroke="currentColor" strokeWidth="1.4" />}
      {state === "crashed" && (
        <>
          <circle cx={c} cy={c} r={r - 0.5} fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d={`M${c - r * 0.7} ${c + r * 0.7}L${c + r * 0.7} ${c - r * 0.7}`} stroke="currentColor" strokeWidth="1.6" />
        </>
      )}
    </svg>
  );
}

/** The outlined uppercase mono stamp. It presses in when its state changes, never on mount. */
export function Stamp({ state, children, onSteel, large }: { state: State; children: ReactNode; onSteel?: boolean; large?: boolean }) {
  const reduce = useReducedMotion();
  const first = useRef(true);
  const [press, setPress] = useState(0);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setPress((n) => n + 1);
  }, [state]);
  return (
    <motion.span
      key={press}
      initial={press && !reduce ? { opacity: 0, scale: 1.35 } : false}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
      className={cx(
        "stamp inline-flex flex-none items-center gap-1.5 rounded-[3px] font-mono font-semibold tracking-[0.08em] whitespace-nowrap uppercase",
        large ? "px-2 py-0.5 text-sm" : "px-1.5 text-xs leading-[18px]",
        onSteel ? HUE[state] : INK[state],
      )}
    >
      <StatusMark state={state} size={large ? 9 : 7} />
      {children}
    </motion.span>
  );
}

export function Ident({ color, className = "h-4" }: { color: string; className?: string }) {
  return <span aria-hidden className={cx("w-[3px] flex-none rounded-full", className)} style={{ background: color }} />;
}

const TICKET_BTN = {
  go: "border-transparent bg-ink text-paper hover:bg-black",
  line: "border-ink-2/55 text-ink hover:border-ink hover:bg-paper-2",
  plain: "border-transparent text-ink-2 hover:bg-paper-2 hover:text-ink",
};

type TicketVariant = keyof typeof TICKET_BTN;
const ticketClass = (variant: TicketVariant, className?: string) =>
  cx(
    "inline-flex h-9 items-center gap-2 rounded border px-3 text-[14px] font-semibold whitespace-nowrap transition-colors duration-150 active:translate-y-px disabled:opacity-45 [&_svg]:size-[15px] [&_svg]:flex-none",
    TICKET_BTN[variant],
    className,
  );

/** A button printed on paper. `to` is a route, `href` an outside link. */
export function TicketButton({
  variant = "plain",
  to,
  href,
  className,
  children,
  ...rest
}: { variant?: TicketVariant; to?: string; href?: string } & ComponentProps<"button">) {
  if (to)
    return (
      <Link to={to} className={ticketClass(variant, className)}>
        {children}
      </Link>
    );
  if (href)
    return (
      <a href={href} className={ticketClass(variant, className)}>
        {children}
      </a>
    );
  return (
    <button type="button" className={ticketClass(variant, className)} {...rest}>
      {children}
    </button>
  );
}

const STEEL_BTN = {
  default: "border-line-strong bg-surface-2 text-fg hover:bg-surface-3",
  primary: "border-paper bg-paper text-ink font-semibold hover:bg-paper-hi",
  ghost: "border-transparent text-fg-2 hover:bg-surface-2 hover:text-fg",
};

export function steelClass(variant: keyof typeof STEEL_BTN = "default", className?: string) {
  return cx(
    "inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-[13px] font-medium whitespace-nowrap transition-colors duration-150 active:translate-y-px [&_svg]:size-[14px] [&_svg]:flex-none",
    STEEL_BTN[variant],
    className,
  );
}

/** A command to paste into a terminal, with a copy button that stamps COPIED. */
export function Command({ lines, label = "Copy commands" }: { lines: string[]; label?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(t);
  }, [copied]);
  return (
    <div className="relative overflow-hidden rounded-md border border-line bg-rail">
      <pre className="overflow-x-auto py-3.5 pr-28 pl-4 text-[13px] leading-[22px] text-fg">
        {lines.map((l) => (
          <span key={l} className="block">
            <span className="mr-2 text-ok select-none">$</span>
            {l}
          </span>
        ))}
      </pre>
      <button
        type="button"
        onClick={() =>
          void navigator.clipboard.writeText(lines.join("\n")).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }
        className={steelClass("default", "absolute top-2.5 right-2.5 h-7 px-2.5 text-xs")}
        aria-label={label}
      >
        {copied ? <Check className="text-ok" /> : <Copy />}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/**
 * The steel rail the tickets hang from: a 4px bar on its own dark strip, with a clip
 * (the logo's device) wherever a ticket hangs. `clips` are Tailwind position classes.
 */
export function Rail({ clips, draw, flush }: { clips: string[]; draw: boolean; flush?: boolean }) {
  return (
    <div aria-hidden className={cx("relative bg-rail", flush ? "pt-0" : "pt-4")}>
      <motion.div
        className="h-1 origin-left rounded-[1px] bg-rail-bar"
        initial={{ scaleX: draw ? 0 : 1 }}
        animate={{ scaleX: 1 }}
        transition={{ duration: 0.5, ease: EASE }}
      />
      {clips.map((c) => (
        <span key={c} className={cx("absolute bottom-[-6px] z-10 h-[6px] w-7 -translate-x-1/2 rounded-b-[2px] bg-rail-bar", c)} />
      ))}
    </div>
  );
}
