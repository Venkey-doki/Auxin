/**
 * The flow's own map above the requests: the services this flow touches, the
 * links between them from the project map, and the path of the selected request
 * lit in order, with the databases, caches and queues it used. Links are edited
 * here or on the Map screen; both change the same `.auxin/topology.json`.
 */
import { ArrowRight, ChevronDown, ChevronRight, LayoutGrid, Plus, Radar } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Popover } from "../components/Popover";
import { Button, CheckBox, cx, IconButton, inputClass, MenuItem, MenuLabel } from "../components/ui";
import type { Service } from "../lib/types";
import { SERVICE_COLORS } from "../lib/util";
import { EdgePanel, toGraphEdge } from "../map/EdgePanel";
import { autoLayout, GraphCanvas, graphEdgeId, type EdgeRun, type GraphNode, type NodeRun } from "../map/GraphCanvas";
import { edgeKey, keepEdge, kindTo, removeEdge, serviceKey } from "../map/model";
import { discover, editTopology, knownNodes, useMap, useTopology } from "../map/store";
import { selectServices, serviceForSpan, useStore } from "../state/store";
import { allSteps, type FlowDoc, type FlowService } from "./model";
import { hopPath, spanPath, type Path } from "./path";
import { journeyOf } from "./runner";
import { rk, serviceIdFor, updateFlow, useFlows } from "./store";
import { resolveTarget } from "./targets";

/* ---------------- service map ---------------- */

export function ServiceMap({ doc, openId, height, setHeight }: { doc: FlowDoc; openId: string | null; height: number; setHeight: (h: number) => void }) {
  const services = useStore(selectServices);
  const runtime = useStore((s) => s.runtime);
  const root = useFlows((s) => s.root);
  const responses = useFlows((s) => s.responses);
  const run = useFlows((s) => s.runs[doc.path]);
  const discovering = useMap((s) => s.discovering);
  const topology = useTopology();
  const last = useRef<number | null>(null);

  // The flow's nodes are named by alias (that's what {{variables}} and traces use); the map by folder.
  const aliasOf = useMemo(() => new Map(doc.services.map((f) => [f.ref, f.alias])), [doc.services]);
  const refOf = useMemo(() => new Map(doc.services.map((f) => [f.alias, f.ref])), [doc.services]);
  const ownNodes: GraphNode[] = useMemo(
    () =>
      doc.services.map((f) => {
        const service = services.find((s) => s.id === serviceIdFor(f.ref));
        const port = service ? (runtime[service.id]?.port ?? service.portHint ?? undefined) : undefined;
        const running = !!service && runtime[service.id]?.status === "running";
        const folder = f.ref === "." ? "The workspace folder" : f.ref;
        return {
          id: f.alias,
          label: f.alias,
          sub: `${port ? `:${port}` : "port unknown"}${service?.framework ? ` · ${service.framework}` : ""}`,
          kind: "service",
          lang: service?.kind,
          color: service?.color,
          tag: !service ? { text: "missing", bad: true } : running ? undefined : { text: "stopped" },
          title: service ? `${folder} · ${running ? "running" : "stopped"}` : `${folder} isn't a service in this workspace`,
          x: f.x,
          y: f.y,
        };
      }),
    [doc.services, services, runtime],
  );

  // Which trace to show: the request being sent during a run, else the open one.
  const focusStep =
    (run?.status === "running" ? allSteps(doc.steps).find((s) => ["sending", "polling"].includes(responses[rk(doc.path, s.id)]?.state ?? "")) : undefined) ??
    allSteps(doc.steps).find((s) => s.id === openId);
  const out = focusStep ? responses[rk(doc.path, focusStep.id)] : undefined;
  const infra = useMemo(
    () => new Map(topology.nodes.filter((n) => !n.service).map((n) => [refOf.has(n.key) ? `${n.key} (${n.kind})` : n.key, n])),
    [topology.nodes, refOf],
  );
  const path = useMemo(() => {
    // Matched to removed nodes too, so what you removed isn't taken for another server of its kind.
    const known = knownNodes();
    const idOf = new Map([...infra].map(([id, n]) => [n.key, id]));
    const service = (name: string) => {
      const id = serviceForSpan(services, name)?.id;
      return doc.services.find((f) => serviceIdFor(f.ref) === id)?.alias;
    };
    const spans = spanPath(out ? journeyOf(out) : [], { service, target: (t) => idOf.get(resolveTarget(t, known)) }, out?.journeyState === "live");
    return spans.stops.length ? spans : hopPath(out?.trace?.hops ?? []);
  }, [out, infra, services, doc.services]);
  const replay = useReplay(path, out?.reqId);
  const focus = path.stops.length ? path.stops.map((s) => s.id) : null;

  // What the request used is on this map only while that request is shown, so it's never saved with the flow.
  const [moved, setMoved] = useState<Record<string, { x: number; y: number }>>({});
  const usedNodes: GraphNode[] = path.stops.flatMap(({ id }) => {
    const n = infra.get(id);
    if (!n) return [];
    return {
      id,
      label: n.label,
      sub: [n.tech, n.endpoint].filter(Boolean).join(" · ") || n.kind,
      kind: n.kind,
      title: `${n.label} · used by this request`,
      beside: path.links.find((l) => l.to === id)?.from,
      ...moved[id],
    };
  });
  const nodes = [...ownNodes, ...usedNodes];
  const idOf = new Map([...aliasOf, ...usedNodes.map((n): [string, string] => [infra.get(n.id)!.key, n.id])]);
  const links = topology.edges.filter((e) => idOf.has(e.from) && idOf.has(e.to));
  const edges = links.map((e) => toGraphEdge(e, (k) => idOf.get(k)!));
  const labelOf = (id: string) => infra.get(id)?.label ?? id;

  const toggleService = (svc: Service) => {
    const isIt = (x: FlowService) => serviceIdFor(x.ref) === svc.id;
    if (doc.services.some(isIt)) {
      updateFlow(doc.path, (f) => ({ ...f, services: f.services.filter((x) => !isIt(x)) }));
      return;
    }
    const ref = root ? serviceKey(svc, root) : svc.path;
    const taken = new Set(doc.services.map((x) => x.alias));
    let alias = svc.name;
    for (let i = 2; taken.has(alias); i++) alias = `${svc.name}-${i}`;
    updateFlow(doc.path, (f) => ({ ...f, services: [...f.services, { ref, alias }] }));
  };

  if (height === 0)
    return (
      <button
        className="flex h-8 flex-none items-center gap-2 border-b border-line bg-rail px-6 text-left text-xs text-fg-3 hover:text-fg-2"
        onClick={() => setHeight(280)}
      >
        <ChevronRight className="size-3.5" /> Service map
        <span className="font-mono">
          {doc.services.length} services · {links.filter((l) => aliasOf.has(l.from) && aliasOf.has(l.to)).length} links
        </span>
      </button>
    );

  return (
    <div className="relative flex-none border-b border-line" style={{ height }}>
      <GraphCanvas
        label="Service map"
        nodes={nodes}
        edges={edges}
        nodeRuns={replay.nodes}
        edgeRuns={replay.edges}
        focus={focus}
        focusLabel={
          focusStep && focus
            ? [
                `Path of request ${allSteps(doc.steps).indexOf(focusStep) + 1}`,
                path.at?.running && `now at ${labelOf(path.at.id)}`,
                // Still going, or not followed to its end.
                path.at && !path.at.running && out?.journeyState !== "done" && `last seen at ${labelOf(path.at.id)}`,
                path.stops.some((s) => s.approx) && "≈ times from logs",
              ]
                .filter(Boolean)
                .join(" · ")
            : undefined
        }
        onMove={(id, x, y) => {
          if (infra.has(id)) setMoved((m) => ({ ...m, [id]: { x, y } }));
          else updateFlow(doc.path, (f) => ({ ...f, services: f.services.map((s) => (s.alias === id ? { ...s, x, y } : s)) }));
        }}
        edgePanel={(g, close) => {
          const e = links.find((l) => graphEdgeId({ from: idOf.get(l.from)!, to: idOf.get(l.to)! }) === graphEdgeId(g))!;
          return (
            <EdgePanel
              edge={e}
              fromLabel={labelOf(g.from)}
              toLabel={labelOf(g.to)}
              onKeep={() => editTopology((t) => keepEdge(t, e.from, e.to, e.kind, topology.nodes))}
              onRemove={() => editTopology((t) => removeEdge(t, e.from, e.to, topology.nodes))}
              onClose={close}
            />
          );
        }}
        toolbar={
          <FlowMapToolbar
            doc={doc}
            workspaceServices={services}
            onToggleService={toggleService}
            onAddLink={(from, to) => {
              const a = refOf.get(from)!;
              const b = refOf.get(to)!;
              editTopology((t) => keepEdge(t, a, b, kindTo(topology.nodes.find((n) => n.key === b)?.kind)));
            }}
            hasLink={(from, to) => links.some((l) => edgeKey(l) === edgeKey({ from: refOf.get(from)!, to: refOf.get(to)! }))}
            onArrange={() => {
              const p = autoLayout(ownNodes, edges);
              setMoved({});
              updateFlow(doc.path, (f) => ({ ...f, services: f.services.map((s) => ({ ...s, ...p[s.alias] })) }));
            }}
            onDetect={() => void discover()}
            detecting={discovering}
          />
        }
        empty={
          <div className="max-w-[420px] text-center">
            <p className="font-semibold text-fg">Add the services these requests go through</p>
            <p className="mt-1 text-sm text-fg-3">Links between them come from the project map, and light up hop by hop when you send a request.</p>
          </div>
        }
      />
      <button
        className="absolute top-3 left-1/2 z-10 -translate-x-1/2 rounded-md bg-surface/90 px-2 py-0.5 text-xs text-fg-3 hover:text-fg"
        onClick={() => setHeight(0)}
        title="Collapse the service map"
      >
        <ChevronDown className="inline size-3.5" /> Hide map
      </button>
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize service map"
        className="group absolute inset-x-0 -bottom-1.5 z-10 flex h-3 cursor-row-resize items-center justify-center"
        onPointerDown={(e) => {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          last.current = e.clientY;
        }}
        onPointerMove={(e) => {
          if (last.current == null) return;
          setHeight(Math.min(600, Math.max(140, height + e.clientY - last.current)));
          last.current = e.clientY;
        }}
        onPointerUp={() => (last.current = null)}
      >
        <span className="h-1 w-10 rounded-full bg-line-strong transition-colors group-hover:bg-fg-3" />
      </div>
    </div>
  );
}

function FlowMapToolbar({
  doc,
  workspaceServices,
  onToggleService,
  onAddLink,
  hasLink,
  onArrange,
  onDetect,
  detecting,
}: {
  doc: FlowDoc;
  workspaceServices: Service[];
  onToggleService: (svc: Service) => void;
  onAddLink: (from: string, to: string) => void;
  hasLink: (from: string, to: string) => boolean;
  onArrange: () => void;
  onDetect: () => void;
  detecting: boolean;
}) {
  const [menu, setMenu] = useState<"services" | "link" | null>(null);
  const svcRef = useRef<HTMLButtonElement>(null);
  const linkRef = useRef<HTMLButtonElement>(null);
  const aliases = doc.services.map((s) => s.alias);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const f = from || aliases[0] || "";
  const t = to || aliases.find((a) => a !== f) || "";
  const inFlow = (svc: Service) => doc.services.some((x) => serviceIdFor(x.ref) === svc.id);

  return (
    <>
      <Button ref={svcRef} size="sm" onClick={() => setMenu(menu === "services" ? null : "services")} aria-expanded={menu === "services"}>
        <Plus /> Services
      </Button>
      <Button ref={linkRef} size="sm" disabled={aliases.length < 2} onClick={() => setMenu(menu === "link" ? null : "link")} aria-expanded={menu === "link"}>
        <ArrowRight /> Link
      </Button>
      <IconButton label="Scan the project again" onClick={onDetect} disabled={detecting}>
        <Radar className={detecting ? "animate-pulse" : undefined} />
      </IconButton>
      <IconButton label="Auto-arrange" onClick={onArrange} disabled={!aliases.length}>
        <LayoutGrid />
      </IconButton>
      <Popover anchor={svcRef} open={menu === "services"} onClose={() => setMenu(null)} align="end" width={300}>
        <MenuLabel>Services in this flow</MenuLabel>
        <div className="max-h-80 overflow-y-auto">
          {workspaceServices.map((s) => (
            <MenuItem key={s.id} onClick={() => onToggleService(s)}>
              <CheckBox on={inFlow(s)} />
              <span className="h-3 w-[3px] flex-none rounded-full" style={{ background: SERVICE_COLORS[s.color] }} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{s.name}</span>
            </MenuItem>
          ))}
        </div>
        <p className="px-2 pt-1.5 pb-1 text-xs text-fg-3">Every service a request can touch. Their logs are searched when tracing.</p>
      </Popover>
      <Popover anchor={linkRef} open={menu === "link"} onClose={() => setMenu(null)} align="end" width={300}>
        <MenuLabel>Add a link</MenuLabel>
        <div className="grid gap-2 p-2">
          <select className={cx(inputClass, "h-8 appearance-none text-sm")} value={f} onChange={(e) => setFrom(e.target.value)} aria-label="From">
            {aliases.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
          <div className="flex justify-center text-fg-3">
            <ArrowRight className="size-4 rotate-90" />
          </div>
          <select className={cx(inputClass, "h-8 appearance-none text-sm")} value={t} onChange={(e) => setTo(e.target.value)} aria-label="To">
            {aliases.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
          <Button
            variant="primary"
            disabled={!f || !t || f === t || hasLink(f, t)}
            onClick={() => {
              onAddLink(f, t);
              setMenu(null);
            }}
          >
            <Plus /> Add link
          </Button>
          <p className="text-xs text-fg-3">Links are saved on the project map, so every flow sees them.</p>
        </div>
      </Popover>
    </>
  );
}

/**
 * Plays a request's path stop by stop (amber, then green or red), once per send. Spans that come
 * later change a stop in place, or add one to play; stops that have played stay lit.
 */
function useReplay(path: Path, send: string | undefined) {
  const [play, setPlay] = useState({ send, done: [] as string[], live: true });
  if (play.send !== send) setPlay({ send, done: [], live: true });
  const next = path.stops.find((s) => !play.done.includes(s.id))?.id;
  useEffect(() => {
    if (next === undefined) return;
    const t = window.setTimeout(() => setPlay((p) => (p.live ? { ...p, done: [...p.done, next], live: false } : { ...p, live: true })), 160);
    return () => window.clearTimeout(t);
  }, [next, play.live, send]);
  return useMemo(() => {
    const nodes: Record<string, NodeRun> = {};
    const edges: Record<string, EdgeRun> = {};
    const done = (id: string) => play.done.includes(id);
    for (const { id, ...run } of path.stops) if (done(id) || (play.live && id === next)) nodes[id] = done(id) ? run : { state: "live" };
    // A link lights up with the later of its two ends.
    for (const l of path.links) if (nodes[l.from] && nodes[l.to]) edges[graphEdgeId(l)] = done(l.from) && done(l.to) ? l.state : "live";
    return { nodes, edges };
  }, [path, play, next]);
}
