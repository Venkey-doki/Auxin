// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({ api: { saveConfig: vi.fn(async () => undefined) } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let unmount = () => {};
afterEach(() => {
  unmount();
  localStorage.clear(); // it remembers whether the sidebar is hidden
  vi.unstubAllGlobals();
});

/** The sidebar next to a service, as on a computer with this `navigator.platform`. */
async function mountOn(platform: string) {
  vi.stubGlobal("navigator", { ...navigator, platform });
  vi.resetModules();
  const [{ Sidebar }, { ServiceView }, { useStore, toggleSidebar }] = await Promise.all([
    import("./Sidebar"),
    import("./ServiceView"),
    import("../state/store"),
  ]);
  const root = "/home/ann/shop";
  const api = { id: "api", name: "api", path: `${root}/api`, kind: "node", framework: null, suggestions: [], defaultCommand: "x", venv: null, portHint: null };
  const workspace = { id: "w", root, name: "shop", overrides: {}, manual: [], hidden: [], groups: [] };
  useStore.setState({ config: { version: 1, activeWorkspaceId: "w", workspaces: [workspace] }, detected: [api] });
  const host = document.body.appendChild(document.createElement("div"));
  const app = createRoot(host);
  unmount = () => {
    act(() => app.unmount());
    host.remove();
  };
  act(() =>
    app.render(
      <>
        <Sidebar />
        <ServiceView id="api" />
      </>,
    ),
  );
  /** Whether the top bar of the sidebar, and that of the service, leave room for the window's buttons. */
  const room = () => [...host.querySelectorAll("div[data-tauri-drag-region]")].map((bar) => bar.className.includes("pl-[84px]"));
  const labels = () => [...host.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));
  return { host, room, labels, toggleSidebar: () => act(toggleSidebar) };
}

describe("what depends on the system", () => {
  it.each([
    { platform: "MacIntel", keys: "⌘K", sidebar: "Show sidebar (⌘B)", reveal: "Reveal in Finder" },
    { platform: "Linux x86_64", keys: "Ctrl+K", sidebar: "Show sidebar (Ctrl+B)", reveal: "Reveal in file manager" },
    { platform: "Win32", keys: "Ctrl+K", sidebar: "Show sidebar (Ctrl+B)", reveal: "Reveal in File Explorer" },
  ])("on $platform", async ({ platform, keys, sidebar, reveal }) => {
    const { host, room, labels, toggleSidebar } = await mountOn(platform);
    expect(host.querySelector("kbd")!.textContent).toBe(keys);
    expect(labels()).toContain(reveal);
    // Only a Mac draws the window's buttons over the app: over the sidebar, or what is there without it.
    const mac = platform === "MacIntel";
    expect(room()).toEqual([mac, false]);
    toggleSidebar();
    expect(labels()).toContain(sidebar);
    expect(room()).toEqual([mac, mac]);
  });
});
