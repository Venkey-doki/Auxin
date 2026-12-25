import { useEffect, useRef, useState } from "react";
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

/** Steel set into the land: commands to run. */
export function Commands({
  lines,
  label = "Copy commands",
  onClose,
  className,
  low = false,
}: {
  lines: string[];
  label?: string;
  /** Set the controls beside the commands, to take no more height than what it replaces. */
  low?: boolean;
  onClose?: () => void;
  className?: string;
}) {
  if (low)
    return (
      <div className={cn("water flex items-center rounded-[6px] bg-bg pr-1.5", className)}>
        <pre tabIndex={0} className="min-w-0 flex-1 overflow-x-auto py-2.5 pl-4 font-mono text-[12.5px] leading-[1.8] text-fg">
          {lines.map((l) => (
            <code key={l} className="block w-max pr-3">
              {l}
            </code>
          ))}
        </pre>
        <div className="flex flex-none flex-col items-stretch">
          <CopyButton text={lines.join("\n")} label="Copy" className="justify-start px-2.5" />
          <Button
            variant="ghost"
            onClick={onClose}
            className="stands h-10 justify-start gap-2 rounded-[3px] px-2.5 text-[14px] text-fg-2 hover:bg-surface-3 hover:text-fg"
          >
            <X /> Close
          </Button>
        </div>
      </div>
    );
  return (
    <div className={cn("water relative rounded-[6px] bg-bg", className)}>
      <pre tabIndex={0} className="overflow-x-auto px-5 pt-4 pb-2 font-mono text-[13.5px] leading-[1.85] text-fg">
        {lines.map((l) => (
          <code key={l} className="block w-max pr-5">
            {l}
          </code>
        ))}
      </pre>
      <div className="flex items-center justify-between px-2 pb-2">
        <CopyButton text={lines.join("\n")} label={label} />
        {onClose && (
          <Button variant="ghost" onClick={onClose} className="stands h-10 rounded-[3px] px-3 text-[14px] text-fg-2 hover:bg-surface-3 hover:text-fg">
            Close
          </Button>
        )}
      </div>
    </div>
  );
}

export const BuildCommands = (p: { onClose?: () => void; className?: string; low?: boolean }) => (
  <Commands lines={SOURCE_COMMANDS} label="Copy the build commands" {...p} />
);
