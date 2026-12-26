import type { ReactNode } from "react";
import { isTodo, type Todo } from "@/lib/todo";
import { cn } from "@/lib/utils";

/** Something still to be filled in, in the site's sign for what is not there yet: a dashed outline. Never on a published page. */
export function Hint({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      title="Fill this in: website/src/content/developer.ts"
      className={cn(
        "moves inline-block rounded-[4px] border-[1.5px] border-dashed border-ink-2 px-2.5 py-1 text-[0.9375rem] leading-snug tracking-normal text-ink-2 in-[.water]:border-fg-2 in-[.water]:text-fg-2",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** The text, or its placeholder. */
export const Text = ({ value }: { value: string | Todo }) => (isTodo(value) ? <Hint>{value.todo}</Hint> : value);
