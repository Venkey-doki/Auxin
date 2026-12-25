import { Columns3, LayoutGrid, ListOrdered, ListTree, Play, Plus, Square, Trash2, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import type { GroupLayout } from "../lib/types";
import {
  activeWorkspace,
  cancelGroupStart,
  canStop,
  confirmDeleteGroup,
  isLive,
  selectServices,
  setGroupLayout,
  startGroup,
  stopAll,
  updateGroup,
  useStore,
} from "../state/store";
import { Board } from "./Board";
import { Popover } from "./Popover";
import { ServicePicker } from "./ServicePicker";
import { StartOrder } from "./StartOrder";
import { StatusMark } from "./status";
import { Button, cx, IconButton, Seg, SegButton, TopBar } from "./ui";

const LAYOUTS: { id: GroupLayout; label: string; icon: typeof Columns3 }[] = [
  { id: "columns", label: "Columns", icon: Columns3 },
  { id: "grid", label: "Grid", icon: LayoutGrid },
  { id: "merged", label: "Merged", icon: ListTree },
];

export function LayoutSwitch({ value, onChange }: { value: GroupLayout; onChange: (l: GroupLayout) => void }) {
  return (
    <Seg label="Log layout">
      {LAYOUTS.map((l) => (
        <SegButton key={l.id} active={value === l.id} onClick={() => onChange(l.id)} title={`${l.label} layout`}>
          <l.icon aria-hidden /> {l.label}
        </SegButton>
      ))}
    </Seg>
  );
}

export function EditableTitle({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <input
      className="h-8 min-w-0 flex-[0_1_340px] rounded-md border border-transparent bg-transparent px-2 -ml-2 text-lg font-semibold tracking-tight hover:border-line focus:border-paper/70 focus:bg-rail focus:outline-none"
      defaultValue={value}
      key={value}
      aria-label="Name"
      spellCheck={false}
      onBlur={(e) => {
        const v = e.target.value.trim();
        if (v && v !== value) onChange(v);
        else e.target.value = value;
      }}
      onKeyDown={(e) => {
        const el = e.target as HTMLInputElement;
        if (e.key === "Enter") el.blur();
        if (e.key === "Escape") {
          el.value = value;
          el.blur();
        }
      }}
    />
  );
}

export function EmptyCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="w-full max-w-[460px]">
      <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
      <div className="mt-2 text-base text-fg-2">{children}</div>
    </div>
  );
}

/** Hands the keyboard focus to `next`, a button that stays, when it goes away itself; else the focus falls back to the top of the page. */
function PassingButton({ next, ...rest }: Omit<ComponentProps<typeof Button>, "ref"> & { next: RefObject<HTMLButtonElement | null> }) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const [button, stays] = [ref.current, next.current];
    return () => {
      if (button === document.activeElement) stays?.focus();
    };
  }, [next]);
  return <Button ref={ref} {...rest} />;
}

/** While the group starts: how far it got, and a way out. */
function StartProgress({ id, next }: { id: string; next: RefObject<HTMLButtonElement | null> }) {
  const launch = useStore((s) => s.launches[id]);
  const services = useStore(selectServices);
  if (!launch) return null;
  const names = launch.waitingFor.map((sid) => services.find((s) => s.id === sid)?.name).filter(Boolean);
  const text = (launch.of > 1 ? `Starting ${launch.stage} of ${launch.of}` : "Starting") + (names.length ? `: waiting for ${names.join(", ")}` : "");
  return (
    <div className="flex flex-none items-center gap-2 border-b border-line bg-surface px-5 py-1.5">
      <StatusMark status="waiting" className="text-warm" />
      <span role="status" className="min-w-0 flex-1 truncate text-sm text-fg-2" title={text}>
        {text}
      </span>
      <PassingButton next={next} size="sm" onClick={() => cancelGroupStart(id)}>
        <X /> Cancel
      </PassingButton>
    </div>
  );
}

export function GroupView({ id }: { id: string }) {
  const group = useStore((s) => activeWorkspace(s)?.groups.find((g) => g.id === id));
  const runtime = useStore((s) => s.runtime);
  const services = useStore(selectServices);
  const starting = useStore((s) => id in s.launches);
  const [adding, setAdding] = useState(false);
  const [ordering, setOrdering] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const orderRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLButtonElement>(null);

  if (!group) return <div className="grid flex-1 place-items-center text-fg-3">This group was deleted.</div>;
  const anyLive = group.serviceIds.some((sid) => canStop(runtime[sid]));
  // One that finished cleanly, like a migration, has nothing left to start.
  const anyDown = services.some((s) => group.serviceIds.includes(s.id) && !isLive(runtime[s.id]) && runtime[s.id]?.status !== "exited");
  const toggle = (sid: string) =>
    updateGroup(group.id, { serviceIds: group.serviceIds.includes(sid) ? group.serviceIds.filter((x) => x !== sid) : [...group.serviceIds, sid] });

  return (
    <>
      <TopBar>
        <EditableTitle value={group.name} onChange={(name) => updateGroup(group.id, { name })} />
        <span className="flex-1" />
        <LayoutSwitch value={group.layout} onChange={(l) => setGroupLayout(group.id, l)} />
        <Button ref={addRef} onClick={() => setAdding((v) => !v)} title="Services" aria-label="Services" aria-haspopup="menu" aria-expanded={adding}>
          {/* Beside "Stop all", this text and "Start the rest" would squeeze the group's name out of a small window. */}
          <Plus /> <span className={cx(anyLive && "max-[1100px]:hidden")}>Services</span>
        </Button>
        <IconButton ref={orderRef} label="Start order" pressed={ordering} onClick={() => setOrdering((v) => !v)}>
          <ListOrdered />
        </IconButton>
        {/* Both in one place, so it's one button that stays: it keeps the focus, and can be handed it. */}
        {anyLive || starting ? (
          <Button ref={mainRef} onClick={() => stopAll(group.serviceIds)}>
            <Square /> Stop all
          </Button>
        ) : (
          <Button ref={mainRef} variant="primary" disabled={!group.serviceIds.length} onClick={() => void startGroup(group.id)}>
            <Play /> Start all
          </Button>
        )}
        {anyLive && anyDown && !starting && (
          <PassingButton next={mainRef} variant="primary" onClick={() => void startGroup(group.id)} title="Start the rest" aria-label="Start the rest">
            <Play /> <span className="max-[1100px]:hidden">Start the rest</span>
          </PassingButton>
        )}
        <IconButton label="Delete group" onClick={() => void confirmDeleteGroup(group.id)}>
          <Trash2 />
        </IconButton>
      </TopBar>
      <Popover anchor={addRef} open={adding} onClose={() => setAdding(false)} align="end" width={320}>
        <ServicePicker selected={group.serviceIds} onToggle={toggle} />
      </Popover>
      <StartProgress id={group.id} next={mainRef} />

      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <Board
            ids={group.serviceIds}
            layout={group.layout}
            onRemove={(sid) => updateGroup(group.id, { serviceIds: group.serviceIds.filter((x) => x !== sid) })}
            empty={
              <EmptyCard title="Put services side by side">
                <p>Pick the services you want to watch together. Each gets its own log column under its ticket, or switch to Merged for one stream.</p>
                <div className="mt-5 rounded-lg border border-line bg-surface p-1.5">
                  <ServicePicker selected={group.serviceIds} onToggle={toggle} />
                </div>
              </EmptyCard>
            }
          />
        </div>
        {ordering && (
          <StartOrder
            group={group}
            onClose={() => {
              setOrdering(false);
              orderRef.current?.focus();
            }}
          />
        )}
      </div>
    </>
  );
}
