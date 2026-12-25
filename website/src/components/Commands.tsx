import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SOURCE_COMMANDS } from "@/lib/release";
import { cn } from "@/lib/utils";

/** Copies text and says that it did. */
export function CopyButton({ text, label, className }: { text: string; label: string; className?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 2200);
  };
  return (
    <Button
      variant="ghost"
      onClick={copy}
      className={cn("stands h-10 gap-2 rounded-[3px] px-3 text-[14px] text-fg hover:bg-surface-3 hover:text-fg", className)}
    >
      {state === "copied" ? <Check className="text-ok" /> : <Copy />}
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Select and copy" : label}</span>
    </Button>
  );
}

const COMMENT = /^\s*(#|\/\/|\/\*|\*[ /]|<!--)|\s+# /;

/** Lines of code, with their comments set back. A long line is broken, and what follows is set in from its start. Copying takes the line as it is. */
export function Lines({ lines }: { lines: string[] }) {
  return lines.map((l, i) => {
    const inset = `${l.search(/\S|$/) + 2}ch`;
    const comment = l.search(COMMENT);
    const end = comment < 0 ? l.length : comment;
    return (
      <code key={i} className="block min-h-[1lh] whitespace-pre-wrap [overflow-wrap:anywhere]" style={{ paddingLeft: inset, textIndent: `-${inset}` }}>
        {l.slice(0, end)}
        <span className="text-fg-3">{l.slice(end)}</span>
      </code>
    );
  });
}

/** Steel set into the land: a terminal or a file. With `copy` there is a button that copies it. */
export function Frame({
  title,
  copy,
  label = "Copy",
  className,
  children,
}: {
  title: ReactNode;
  copy?: string;
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <figure className={cn("water overflow-hidden rounded-[6px] bg-bg text-[13px] leading-[1.75]", className)}>
      <figcaption className="flex min-h-12 items-center justify-between gap-3 border-b border-line bg-surface py-1 pr-1.5 pl-5 text-fg-2">
        <span className="min-w-0 py-1.5 font-mono leading-normal [overflow-wrap:anywhere]">{title}</span>
        {copy && <CopyButton text={copy} label={label} className="flex-none" />}
      </figcaption>
      {children}
    </figure>
  );
}

/** Commands to run. */
export function Commands({ lines, label = "Copy commands", className }: { lines: string[]; label?: string; className?: string }) {
  return (
    <Frame title={<span className="font-sans text-[14px]">Terminal</span>} copy={lines.join("\n")} label={label} className={className}>
      <pre className="px-5 py-4">
        <Lines lines={lines} />
      </pre>
    </Frame>
  );
}

/**
 * The landing page's own form of the build commands, with the controls after them. With `onClose` they stand beside the commands
 * where there is room, to take no more height than the buttons they replace.
 */
export function BuildCommands({ onClose, className }: { onClose?: () => void; className?: string }) {
  return (
    <div className={cn("water rounded-[6px] bg-bg", onClose && "sm:flex sm:items-center sm:pr-1.5", className)}>
      <pre className={onClose ? "min-w-0 flex-1 px-4 pt-2.5 text-[12.5px] leading-[1.55] sm:py-2" : "px-5 pt-4 pb-2 text-[13.5px] leading-[1.85]"}>
        <Lines lines={SOURCE_COMMANDS} />
      </pre>
      <div className={cn("flex", onClose ? "flex-none justify-between px-1 pb-1 sm:flex-col sm:p-0" : "px-2 pb-2")}>
        <CopyButton text={SOURCE_COMMANDS.join("\n")} label={onClose ? "Copy" : "Copy the build commands"} className="justify-start" />
        {onClose && (
          <Button
            variant="ghost"
            onClick={onClose}
            className="stands h-10 justify-start gap-2 rounded-[3px] px-3 text-[14px] text-fg-2 hover:bg-surface-3 hover:text-fg"
          >
            <X /> Close
          </Button>
        )}
      </div>
    </div>
  );
}
