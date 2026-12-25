/**
 * The website's live demo: this app on its fake backend inside an iframe. With
 * `?embed` it opens straight on the workspace's first group, without the
 * sidebar, and the page around it can start or stop that group, or follow one
 * request through it. The page hears back how the group is doing, and whether
 * it's the request that is on screen.
 */
import { shownStatus } from "../components/status";
import { runFlow } from "../flows/runner";
import { updateFlow } from "../flows/store";
import type { Runtime } from "../lib/types";
import { activeWorkspace, isLive, navigate, setGroupLayout, startService, stopAll, useStore, waitFor } from "../state/store";

type ToDemo = { type: "auxin-demo"; action: "start" | "stop" | "follow" | "logs" };
export type FromDemo = { type: "auxin-demo"; state: "stopped" | "starting" | "running"; following: boolean };

/** Its first request goes through every sample service, a database, a cache, a queue and Stripe. */
const FOLLOWED = "flows/place-an-order.flow.json";

/**
 * A followed request, in half a window: its map, and right under it its journey. The editor of the request makes room for
 * them. The map is only looked at here, because it would take the wheel from the page around it. On a phone its names would
 * be too small to read, and the journey has them too.
 */
const FLOW_STYLE = `
  :root { --map: 270px; }
  @media (max-width: 760px) { :root { --map: 230px; } }
  @media (max-width: 560px) { :root { --map: 0px; } }
  div:has(> [aria-label="Resize service map"]) { height: var(--map) !important; overflow: hidden; pointer-events: none; }
  div:has(> [aria-label="Resize service map"]) :is(button, [role="separator"], div:has(> [aria-label="Zoom out"])),
  [aria-label="Delete flow"] { display: none; }
  div:has(> [aria-label="Resize service map"]) + div {
    overflow: hidden;
    > div { max-width: none; padding: 0; }
    > div > :not(.overflow-hidden), .group.h-11 { display: none; }
    > div > .overflow-hidden { border: 0; border-radius: 0; }
    [class*="@container"] { border: 0; }
    [class*="@container"] > div { display: block; }
    [class*="@container"] > div > :first-child, .flex-col > :not(.overflow-y-auto) { display: none; }
    .flex-col > .overflow-y-auto { height: calc(100vh - 52px - var(--map)); }
  }
  @media (max-width: 760px) { [aria-label="Environment"], [aria-label="Run history"] { display: none; } }`;

function firstGroup() {
  return activeWorkspace()?.groups[0];
}

export function installDemoEmbed() {
  if (!new URLSearchParams(location.search).has("embed")) return;
  useStore.setState({ sidebarCollapsed: true });
  // The website gives the demo about 60% of a window: the lanes share it instead of keeping
  // the app's 320px minimum, so the whole sample stack is visible at once. A lane's port
  // link would open the visitor's own localhost, and Restart isn't needed for a look, so
  // both make room for the service's name; deleting the sample group has no place in a
  // demo, which leaves the group's name room to read. A page's frame has no window buttons
  // either, so on a Mac the bar needs no space for them.
  const style = document.createElement("style");
  style.textContent = `[data-lane] { min-width: 0 !important; }
    [data-lane] button[title^="Open http"], [data-lane] button[title="Restart"] { display: none; }
    [aria-label="Delete group"], [aria-label^="Show sidebar"] { display: none; }
    input[aria-label="Name"] { min-width: 6.5rem; }
    [data-tauri-drag-region] { padding-left: 20px !important; }
    @media (max-width: 760px) { [aria-label="Log layout"] { display: none; } }
    @media (max-width: 560px) { button:has(> .lucide-plus) { display: none; } }
    ${FLOW_STYLE}`;
  document.head.append(style);

  // A field that takes the focus as the app opens would take it from the page around it, and scroll that page to itself.
  // So nothing takes it until the visitor does something in here.
  const { focus } = HTMLElement.prototype;
  HTMLElement.prototype.focus = () => {};
  const giveBack = () => (HTMLElement.prototype.focus = focus);
  for (const act of ["pointerdown", "keydown"]) window.addEventListener(act, giveBack, { capture: true, once: true });

  let opened = 0;
  let last = "";
  useStore.subscribe((s) => {
    const group = firstGroup();
    if (!s.ready || !group) return;
    if (!opened) {
      opened = Date.now();
      // On a phone, side-by-side lanes would leave each a sliver: show the logs merged into one,
      // with long lines wrapped and timestamps off, so the message gets the width (pressing the
      // log's own toggles once they appear, also after a followed request took their place).
      if (window.innerWidth < 560) {
        setGroupLayout(group.id, "merged");
        let set: HTMLButtonElement;
        const watch = new MutationObserver(() => {
          const wrap = document.querySelector<HTMLButtonElement>('button[aria-label="Wrap lines"]');
          const times = document.querySelector<HTMLButtonElement>('button[aria-label="Timestamps"]');
          if (!wrap || !times || wrap === set) return;
          set = wrap;
          if (wrap.getAttribute("aria-pressed") !== "true") wrap.click();
          if (times.getAttribute("aria-pressed") === "true") times.click();
        });
        watch.observe(document.body, { childList: true, subtree: true });
      }
      navigate({ type: "group", id: group.id });
    }
    // Notices from loading the sample data (a format upgrade, for one) mean nothing to a visitor.
    if (s.toasts.length && Date.now() - opened < 4000) useStore.setState({ toasts: [] });
    const services = group.serviceIds.map((id) => s.runtime[id]);
    const starting = services.some((r) => shownStatus(r, Date.now()) === "starting");
    const status: FromDemo = {
      type: "auxin-demo",
      state: starting ? "starting" : services.some(isLive) ? "running" : "stopped",
      following: s.view.type === "flow",
    };
    const key = JSON.stringify(status);
    if (key === last) return;
    last = key;
    window.parent.postMessage(status, location.origin);
  });

  // Only the page this demo is served from may drive it. What was asked last counts: it ends the waiting of the one before.
  let asked = 0;
  window.addEventListener("message", (e: MessageEvent<ToDemo>) => {
    if (e.origin !== location.origin || e.source !== window.parent || e.data?.type !== "auxin-demo") return;
    const { action } = e.data;
    const { id, serviceIds } = firstGroup()!;
    const mine = ++asked;
    if (action === "stop") return stopAll();
    if (action !== "follow") navigate({ type: "group", id });
    if (action === "logs") return;
    const all = (is: (r?: Runtime) => boolean) => waitFor(() => serviceIds.every((s) => is(useStore.getState().runtime[s])), 8000);
    // One that is still stopping can't be started yet.
    void all((r) => r?.status !== "stopping").then(async () => {
      if (mine !== asked) return;
      serviceIds.forEach((s) => void startService(s));
      if (action !== "follow" || !(await all((r) => r?.status === "running" && !!r.port)) || mine !== asked) return;
      updateFlow(FOLLOWED, (f) => ({ ...f, steps: f.steps.slice(0, 1) }));
      navigate({ type: "flow", id: FOLLOWED });
      void runFlow(FOLLOWED);
    });
  });
}
