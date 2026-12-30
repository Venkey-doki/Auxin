// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

/** The files as they are written, and the ones that can't be. */
const disk = vi.hoisted(() => ({ files: {} as Record<string, string>, full: "" }));
vi.mock("../lib/api", () => ({
  api: {
    auxinWrite: vi.fn(async (_root: string, path: string, text: string) => {
      if (path === disk.full) throw "No space left on device";
      disk.files[path] = text;
    }),
    auxinRead: vi.fn(async () => "{}"),
    saveConfig: vi.fn(async () => undefined),
    discoverTopology: vi.fn(async () => ({ nodes: [], edges: [] })),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { useStore } from "../state/store";
import { FlowScreen } from "./FlowScreen";
import { newFlow, parseEnv, type EnvDoc } from "./model";
import { flowIssues } from "./runner";
import { useFlows } from "./store";

const flow = newFlow("flows/f.flow.json", "F");
const SECRET = "env/local.secret.json";

let root: Root;
let host: HTMLElement;
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));
const text = () => host.textContent;
const addButton = () => [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === "Add request")!;

function mount(env: Partial<EnvDoc> | null = {}, broken: Record<string, string> = {}) {
  useStore.setState({
    config: { version: 1, activeWorkspaceId: "w", workspaces: [{ id: "w", root: "/w", name: "w", overrides: {}, manual: [], hidden: [], groups: [] }] },
    detected: [],
    runtime: {},
  });
  const envs: Record<string, EnvDoc> = env ? { local: { ...parseEnv("local"), ...env } } : {};
  useFlows.setState({ root: "/w", loaded: true, flows: { [flow.path]: flow }, envs, responses: {}, runs: {}, extracted: {}, invalid: {}, broken });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<FlowScreen path={flow.path} />));
}

function paste(command: string) {
  const area = host.querySelector<HTMLTextAreaElement>('[aria-label="curl command"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, command);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Adds the request, and gives the flow file once it's saved. */
async function add() {
  await act(async () => addButton().click());
  await wait(350);
  return disk.files[flow.path];
}

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  disk.files = {};
  disk.full = "";
});

describe("pasting a curl command for a service with a space or a sign in its name", () => {
  /** Its port is known from its files, or not at all. */
  const service = (name: string, portHint: number | null) => {
    const found = {
      id: "/w/demand",
      name: "demand",
      path: "/w/demand",
      kind: "python",
      framework: null,
      suggestions: [],
      defaultCommand: "make dev",
      venv: null,
      portHint,
    };
    const { config } = useStore.getState();
    const workspaces = config.workspaces.map((w) => ({ ...w, overrides: { "/w/demand": { name } } }));
    act(() => useStore.setState({ detected: [found], config: { ...config, workspaces } }));
  };
  const saved = () => useFlows.getState().flows[flow.path];
  /** The name as the URL field shows it. */
  const marked = (name: string) => [...host.querySelectorAll("span")].filter((s) => s.textContent === `{{${name}}}` && s.classList.contains("rounded-sm"));

  it.each(["DEMAND PROFILE", "orders (old)"])("writes its name, and the request goes to its address: %s", async (name) => {
    mount();
    service(name, 8003);
    paste("curl http://localhost:8003/status");
    expect(text()).toContain(`{{${name}}}/status`);
    await add();
    expect(saved().steps).toMatchObject([{ url: `{{${name}}}/status` }]);
    expect(flowIssues(saved())).toEqual([]);
    expect(text()).toContain("http://localhost:8003/status");
    expect(text()).not.toContain("no value for");
    expect(marked(name)[0].className).toContain("text-paper");

    // Without a port there is nowhere to send it.
    service(name, null);
    expect(flowIssues(saved()).map((i) => i.message)).toEqual([
      `Auxin doesn't know ${name}'s port yet. Start it once and its port is remembered, or set its URL under Environment.`,
    ]);
    expect(text()).toContain(`no value for {{${name}}}`);
    expect(marked(name)[0].className).toContain("text-warm");
  });
});

describe("pasting a curl command", () => {
  const PASTED = `curl 'http://a/b' \\
    -H 'authorization: Bearer tok-123' \\
    -b 'session=ses-456; theme=dark' \\
    -H 'X-Api-Key: key-789' \\
    -H 'accept: */*'`;
  const inFlow = (file: string) => JSON.parse(file).steps[0].http.headers;

  it("puts its credentials into the environment's secrets, and says so before that", async () => {
    mount({ vars: { region: "EU" }, secrets: { cookie: "another" } });
    paste(PASTED);
    expect(text()).toContain(
      "Saved as secrets in “local” (git-ignored), not in the flow file: authorization as {{token}}, Cookie as {{cookie2}}, X-Api-Key as {{apiKey}}.",
    );
    expect(text()).not.toMatch(/Will be in the flow file/);
    expect(disk.files).toEqual({});

    const file = await add();
    expect(inFlow(file)).toEqual({ authorization: "Bearer {{token}}", Cookie: "{{cookie2}}", "X-Api-Key": "{{apiKey}}", accept: "*/*" });
    expect(JSON.parse(disk.files[SECRET]).vars).toEqual({
      cookie: "another",
      token: "tok-123",
      cookie2: "session=ses-456; theme=dark",
      apiKey: "key-789",
    });
    for (const [path, content] of Object.entries(disk.files)) if (path !== SECRET) expect(content).not.toMatch(/tok-123|ses-456|key-789/);
  });

  it("names what will be in the flow file as it is, and not its value", async () => {
    mount();
    paste(`curl 'http://a/b?api_key=key-789&page=2' -H 'X-Csrf-Token: csrf-1' -d '{"user":"ann","password":"pw-456"}'`);
    const note = [...host.querySelectorAll("span")].find((s) => s.textContent.startsWith("Will be in the flow file"))!.textContent;
    expect(note).toContain("Will be in the flow file as written here: api_key, X-Csrf-Token, password.");
    expect(note).not.toMatch(/key-789|csrf-1|pw-456|user|page/);
    expect(text()).not.toMatch(/Saved as/);
    expect(disk.files).toEqual({});
    // They stay where they are.
    expect(await add()).toContain("api_key=key-789");
  });

  it("makes the first environment when there is none", async () => {
    mount(null);
    paste(PASTED);
    expect(text()).toContain("Saved as secrets in “local”");
    expect(await add()).not.toMatch(/tok-123|ses-456|key-789/);
    expect(JSON.parse(disk.files[SECRET]).vars).toMatchObject({ token: "tok-123" });
  });

  it("adds nothing while the environment's files can't be read, and keeps what you pasted", async () => {
    mount(null, { "env/local.json": "Unexpected token" });
    paste(PASTED);
    expect(text()).toContain("These secrets can't be saved: .auxin/env/local.json or its secret file can't be read.");
    expect(addButton().disabled).toBe(true);
    await add();
    expect(disk.files).toEqual({});
    expect(host.querySelector("textarea")!.value).toBe(PASTED);
    // A request without any can be added.
    paste("curl http://a/b");
    expect(addButton().disabled).toBe(false);
  });

  it("keeps them out of the flow file also when the secret file can't be written", async () => {
    mount();
    disk.full = SECRET;
    paste(PASTED);
    const file = await add();
    expect(inFlow(file)).toMatchObject({ authorization: "Bearer {{token}}", Cookie: "{{cookie}}", "X-Api-Key": "{{apiKey}}" });
    for (const content of Object.values(disk.files)) expect(content).not.toMatch(/tok-123|ses-456|key-789/);
    expect(useStore.getState().toasts.map((t) => t.title)).toContain("Couldn't save env/local.secret.json");
  });
});
