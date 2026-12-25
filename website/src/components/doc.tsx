/**
 * What a page of text is made of: the docs and the worked examples use these and nothing else, so that every page reads the same.
 * They carry no space around them: <Prose> sets it.
 */
import type { ReactNode } from "react";
import { Link } from "react-router";
import { Kbd } from "@/components/ui/kbd";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { onMac } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { CopyButton } from "./Commands";

export { Commands } from "./Commands";

/** The column of text: sets the size, and the space between everything in it. */
export function Prose({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("prose-flow text-[1.0625rem] leading-[1.65]", className)}>{children}</div>;
}

/** A part of a page, with a heading that can be linked to. */
export function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-16">
      <h2 id={id} className="scroll-mt-10 text-[1.75rem] leading-tight font-[640] tracking-[-0.025em] text-balance [font-stretch:116%]">
        {title}
      </h2>
      <Prose className="mt-5">{children}</Prose>
    </section>
  );
}

/** A heading inside a section. */
export const H3 = ({ children }: { children: ReactNode }) => (
  <h3 className="pt-3 text-[1.25rem] leading-snug font-[640] tracking-[-0.015em] text-balance [font-stretch:112%]">{children}</h3>
);

export const P = ({ children }: { children: ReactNode }) => <p className="max-w-[66ch] text-pretty">{children}</p>;

/** A name exactly as the app shows it: a button, a tab, a setting. */
export const B = ({ children }: { children: ReactNode }) => <strong className="font-[640] [font-stretch:104%]">{children}</strong>;

/** A link: a route of this site, a #section of the page, or an address elsewhere. */
export function A({ to, children }: { to: string; children: ReactNode }) {
  return /^[/#]/.test(to) ? (
    <Link to={to} className="link">
      {children}
    </Link>
  ) : (
    <a href={to} className="link">
      {children}
    </a>
  );
}

/** Code inside a sentence: a file, a command, a value. */
export const Code = ({ children }: { children: ReactNode }) => (
  <code className="rounded-[3px] bg-paper-2 box-decoration-clone px-[0.35em] py-[0.12em] text-[0.86em] [overflow-wrap:anywhere] in-[.water]:bg-surface-3">
    {children}
  </code>
);

const OTHER: Record<string, string> = { "⌘": "Ctrl", "⇧": "Shift", "⌥": "Alt", "↵": "Enter" };
/**
 * A shortcut, written as on a Mac: <Keys>⌘⇧K</Keys>. Others see it as Ctrl+Shift+K.
 * With `exact` it is shown as it stands, where a sentence names both.
 */
export function Keys({ exact = false, children }: { exact?: boolean; children: string }) {
  const keys = exact || onMac ? children : [...children].map((k) => OTHER[k] ?? k).join("+");
  return (
    <Kbd className="h-[1.55em] rounded-[4px] border border-paper-line bg-paper-hi px-[0.45em] align-[0.08em] font-sans text-[0.86em] font-[560] text-ink select-auto">
      {keys}
    </Kbd>
  );
}

export function List({ items }: { items: ReactNode[] }) {
  return (
    <ul className="max-w-[66ch] list-disc space-y-2.5 pl-5 marker:text-ink-2">
      {items.map((item, i) => (
        <li key={i} className="pl-1 text-pretty">
          {item}
        </li>
      ))}
    </ul>
  );
}

/** The first column names what the row is about. */
export function DocTable({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <Table className="text-[1rem]">
      <TableHeader>
        <TableRow className="border-b-[1.5px] border-ink hover:bg-transparent">
          {head.map((h, i) => (
            <TableHead key={h} className={cn("stands h-10 text-[14px] whitespace-normal", !i && "w-[7.5rem] pl-0 sm:w-[9rem]")}>
              {h}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row, r) => (
          <TableRow key={r} className="border-paper-line hover:bg-paper-2">
            {row.map((cell, i) => (
              <TableCell key={i} className={cn("py-3.5 align-top text-[1rem] whitespace-normal", i ? "min-w-[9rem]" : "stands pl-0")}>
                {cell}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** Something the reader would otherwise trip over. One or two in a page, not more. */
export function Note({ title = "Note", children }: { title?: string; children: ReactNode }) {
  return (
    <aside className="rounded-[6px] bg-paper-2 px-5 py-4">
      <p className="max-w-[62ch] text-pretty">
        <strong className="stands">{title}. </strong>
        {children}
      </p>
    </aside>
  );
}

/** A file: its name, its text, a way to copy it. Long files scroll inside. */
export function CodeFile({ name, code, className }: { name: string; code: string; className?: string }) {
  const text = code.replace(/^\n|\s+$/g, "");
  return (
    <figure className={cn("water overflow-hidden rounded-[6px] bg-bg", className)}>
      <figcaption className="flex items-center justify-between gap-3 border-b border-line bg-surface py-1 pr-1.5 pl-5">
        <span className="truncate font-mono text-[13px] text-fg-2">{name}</span>
        <CopyButton text={text} label="Copy" className="flex-none" />
      </figcaption>
      <pre tabIndex={0} className="max-h-[30rem] overflow-auto px-5 py-4 font-mono text-[13px] leading-[1.75] text-fg">
        <code className="block w-max pr-5">
          {text.split("\n").map((l, i) => (
            <span key={i} className={cn("block min-h-[1.75em]", /^\s*(#|\/\/|\/\*|\*|<!--)/.test(l) && "text-fg-3")}>
              {l}
            </span>
          ))}
        </code>
      </pre>
    </figure>
  );
}

/** Things to do one after the other. */
export function Steps({ items }: { items: { title: ReactNode; body?: ReactNode }[] }) {
  return (
    <ol className="relative">
      {items.map((s, i) => (
        <li key={i} className="relative grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-4 pb-7 last:pb-0">
          {i < items.length - 1 && <span className="absolute top-7 bottom-0 left-[0.8125rem] w-px bg-ink" aria-hidden />}
          <span className="nums mt-px grid size-7 place-items-center rounded-full border-[1.5px] border-ink bg-paper text-[14px] leading-none font-[640]">
            {i + 1}
          </span>
          <div className="min-w-0">
            <p className="stands leading-[1.75rem]">{s.title}</p>
            {s.body && <Prose className="mt-1.5">{s.body}</Prose>}
          </div>
        </li>
      ))}
    </ol>
  );
}
