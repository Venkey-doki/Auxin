/**
 * The website's live demo: this app on its fake backend inside an iframe. With
 * `?embed` it opens straight on the workspace's first group, without the
 * sidebar, and the page around it can start or stop that group. The page hears
 * back how many of the group's services are live.
 */
import { activeWorkspace, isLive, navigate, setGroupLayout, startService, stopAll, useStore } from "../state/store";

type ToDemo = { type: "auxin-demo"; action: "start" | "stop" };
export type FromDemo = { type: "auxin-demo"; running: number; total: number };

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
  // demo, which leaves the group's name room to read.
  const style = document.createElement("style");
  style.textContent = `[data-lane] { min-width: 0 !important; }
    [data-lane] button[title^="Open http"], [data-lane] button[title="Restart"] { display: none; }
    [aria-label="Delete group"], [aria-label^="Show sidebar"] { display: none; }
    input[aria-label="Name"] { min-width: 6.5rem; }
    @media (max-width: 760px) { [aria-label="Log layout"] { display: none; } }
    @media (max-width: 560px) { button:has(> .lucide-plus) { display: none; } }`;
  document.head.append(style);

  let opened = 0;
  let last = "";
  useStore.subscribe((s) => {
    const group = firstGroup();
    if (!s.ready || !group) return;
    if (!opened) {
      opened = Date.now();
      // On a phone, side-by-side lanes would leave each a sliver: show the logs merged into one,
      // with long lines wrapped and timestamps off, so the message gets the width (pressing the
      // log's own toggles once they appear).
      if (window.innerWidth < 560) {
        setGroupLayout(group.id, "merged");
        const watch = new MutationObserver(() => {
          const wrap = document.querySelector<HTMLButtonElement>('button[aria-label="Wrap lines"]');
          const times = document.querySelector<HTMLButtonElement>('button[aria-label="Timestamps"]');
          if (!wrap || !times) return;
          watch.disconnect();
          if (wrap.getAttribute("aria-pressed") !== "true") wrap.click();
          if (times.getAttribute("aria-pressed") === "true") times.click();
        });
        watch.observe(document.body, { childList: true, subtree: true });
      }
      navigate({ type: "group", id: group.id });
    }
    // Notices from loading the sample data (a format upgrade, for one) mean nothing to a visitor.
    if (s.toasts.length && Date.now() - opened < 4000) useStore.setState({ toasts: [] });
    const status: FromDemo = { type: "auxin-demo", running: group.serviceIds.filter((id) => isLive(s.runtime[id])).length, total: group.serviceIds.length };
    const key = `${status.running}/${status.total}`;
    if (key === last) return;
    last = key;
    window.parent.postMessage(status, location.origin);
  });

  // Only the page this demo is served from may drive it.
  window.addEventListener("message", (e: MessageEvent<ToDemo>) => {
    if (e.origin !== location.origin || e.source !== window.parent || e.data?.type !== "auxin-demo") return;
    const group = firstGroup();
    if (e.data.action === "start") group?.serviceIds.forEach((id) => void startService(id));
    if (e.data.action === "stop") void stopAll();
  });
}
