import { useEffect, useMemo, useRef, useState } from "react";
import { Command as Search } from "cmdk";
import { SearchIcon, X } from "lucide-react";
import { useNavigate } from "react-router";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { search, type Hit } from "@/content/docs/search";
import { DOCS } from "@/content/docs";

/** Searches the docs' page names, headings and text. */
export function DocsSearch({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  // It opens with a key as well as with a button, so it has no trigger of its own to give the focus back to.
  const opener = useRef<Element | null>(null);
  const chose = useRef(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="water top-[12svh] max-w-[calc(100%-1.5rem)] translate-y-0 overflow-hidden rounded-[6px] bg-surface p-0 sm:max-w-[38rem]"
        onOpenAutoFocus={() => {
          opener.current = document.activeElement;
          chose.current = false;
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (!chose.current && opener.current instanceof HTMLElement) opener.current.focus();
        }}
      >
        <DialogTitle className="sr-only">Search the docs</DialogTitle>
        <DialogDescription className="sr-only">Find a page or a part of one by any word in it</DialogDescription>
        <Results
          close={() => onOpenChange(false)}
          choose={() => {
            chose.current = true;
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function Results({ close, choose }: { close: () => void; choose: () => void }) {
  const go = useNavigate();
  const [query, setQuery] = useState("");
  const hits = useMemo(() => search(query), [query]);
  // Without a word it is the menu; with one, the best answer comes first, whatever group it is in.
  const groups: { name?: string; hits: Hit[] }[] = query.trim()
    ? [{ hits }]
    : DOCS.map((g) => ({ name: g.name, hits: hits.filter((h) => h.group === g.name) }));
  // Said once the typing has stopped, not at every letter.
  const [said, setSaid] = useState("");
  useEffect(() => {
    const found = hits.length ? `${hits.length} ${hits.length === 1 ? "result" : "results"}` : "Nothing found";
    const timer = setTimeout(() => setSaid(query.trim() && found), 600);
    return () => clearTimeout(timer);
  }, [query, hits]);
  return (
    <Command shouldFilter={false} className="rounded-none! bg-surface">
      <div className="mb-1 flex items-center gap-3 border-b border-line-strong pl-3">
        <SearchIcon className="size-[18px] flex-none text-fg-2" aria-hidden />
        <Search.Input
          value={query}
          onValueChange={setQuery}
          placeholder="Search pages, headings and text"
          className="h-13 w-full bg-transparent text-[16px] outline-none! placeholder:text-fg-2"
        />
        <Button
          variant="ghost"
          onClick={close}
          className="stands h-10 flex-none gap-1.5 rounded-[3px] px-2.5 text-[14px] text-fg-2 hover:bg-surface-3 hover:text-fg"
        >
          <X /> Close
        </Button>
      </div>
      <p className="sr-only" role="status">
        {said}
      </p>
      <CommandList className="max-h-[min(60svh,30rem)]">
        <CommandEmpty className="px-6 text-[15px] text-fg-2">Nothing in the docs has “{query.trim()}” in it. Try one word, or a shorter one.</CommandEmpty>
        {groups.map((g) => (
          <CommandGroup key={g.name ?? "found"} heading={g.name} className="**:[[cmdk-group-heading]]:px-3 **:[[cmdk-group-heading]]:text-[13px]">
            {g.hits.map((h) => (
              <CommandItem
                key={h.to}
                value={h.to}
                className="min-h-10 rounded-[4px]! px-3 text-[15px] [&>svg:last-child]:hidden"
                onSelect={() => {
                  choose();
                  void go(h.to);
                }}
              >
                <span className="min-w-0 flex-1 py-0.5">
                  <span className="flex flex-wrap items-baseline gap-x-2.5">
                    <span className="stands">{h.section || h.page}</span>
                    {query.trim() && <span className="text-[13.5px] text-fg-2">{h.section ? h.page : h.group}</span>}
                  </span>
                  {query.trim() && h.around && (
                    <span className="block truncate text-[14px] text-fg-2">
                      {h.around[0]}
                      <mark className="bg-transparent font-[640] text-fg">{h.around[1]}</mark>
                      {h.around[2]}
                    </span>
                  )}
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
    </Command>
  );
}
