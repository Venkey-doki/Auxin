import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({ api: { start: vi.fn(async () => 1), langfuseProxy: vi.fn(async () => 50123) } }));

import { api } from "../lib/api";
import type { DetectedService, ServiceOverride } from "../lib/types";
import { getLogs } from "./logs";
import { selectServices, startService, useStore } from "./store";

const start = vi.mocked(api.start);
const proxy = vi.mocked(api.langfuseProxy);

/** Puts one detected service in the workspace, with these detection results and overrides. */
function setup(detected: Partial<DetectedService>, override: ServiceOverride, port: number | null = 4318) {
  const service: DetectedService = {
    id: "planner",
    name: "planner",
    path: "/w/planner",
    kind: "python",
    framework: null,
    suggestions: [],
    defaultCommand: "python main.py",
    venv: null,
    portHint: null,
    langfuse: true,
    ...detected,
  };
  useStore.setState({
    detected: [service],
    config: {
      version: 1,
      activeWorkspaceId: "w",
      workspaces: [{ id: "w", root: "/w", name: "w", overrides: { planner: override }, manual: [], hidden: [], groups: [] }],
    },
    runtime: {},
    otel: { port, fallback: false, error: null, spans: 0 },
  });
}

/** The variables the service is started with. */
async function startedWith(...args: Parameters<typeof setup>) {
  setup(...args);
  expect(await startService("planner")).toBe(true);
  return start.mock.lastCall![0].env;
}
/** A Langfuse address as the scan reports it. */
const at = (url: string): [string, string][] => [["LANGFUSE_BASE_URL", url]];
const langfuseVars = (env: [string, string][]) => env.filter(([k]) => k.startsWith("LANGFUSE_"));

const service = (...args: Parameters<typeof setup>) => {
  setup(...args);
  return selectServices(useStore.getState())[0];
};

beforeEach(() => {
  start.mockClear();
  proxy.mockClear();
});

describe("receiving a Langfuse SDK's traces", () => {
  it("starts the service with Auxin's address, placeholder keys and its name", async () => {
    const env = await startedWith({}, { langfuse: "receive", env: [["PORT", "4000"]] });
    expect(env).toEqual([
      ["PORT", "4000"],
      // Every address an SDK version may look for: one it doesn't find would be Langfuse's cloud.
      ["LANGFUSE_BASE_URL", "http://127.0.0.1:4318"],
      ["LANGFUSE_HOST", "http://127.0.0.1:4318"],
      ["LANGFUSE_BASEURL", "http://127.0.0.1:4318"],
      ["LANGFUSE_PUBLIC_KEY", "auxin-placeholder"],
      ["LANGFUSE_SECRET_KEY", "auxin-placeholder"],
      ["OTEL_SERVICE_NAME", "planner"],
      ["OTEL_BSP_SCHEDULE_DELAY", "200"],
    ]);
  });

  it("is off until switched on", async () => {
    expect(await startedWith({}, {})).toEqual([]);
  });

  it("works next to OpenTelemetry traces, setting each variable once", async () => {
    const env = await startedWith({ otel: true, otelServiceName: "planner-svc" }, { langfuse: "receive" });
    const names = env.map(([k]) => k);
    expect(new Set(names).size).toBe(names.length);
    expect(env).toContainEqual(["OTEL_EXPORTER_OTLP_ENDPOINT", "http://127.0.0.1:4318"]);
    expect(env).toContainEqual(["OTEL_SERVICE_NAME", "planner-svc"]);
    expect(langfuseVars(env)).toHaveLength(5);
  });

  it("doesn't redirect the service's other exporter", async () => {
    const env = await startedWith({ otel: true, otelEndpoint: true }, { langfuse: "receive" });
    expect(env.some(([k]) => k.startsWith("OTEL_EXPORTER_"))).toBe(false);
    expect(langfuseVars(env)).toHaveLength(5);
  });

  it("keeps OpenTelemetry variables the user set", async () => {
    const own: [string, string][] = [
      ["OTEL_SERVICE_NAME", "mine"],
      ["OTEL_BSP_SCHEDULE_DELAY", "1000"],
    ];
    const env = await startedWith({}, { langfuse: "receive", env: own });
    expect(env.filter(([k]) => k.startsWith("OTEL_"))).toEqual(own);
  });

  it("keeps the send delay from the service's .env", async () => {
    const delay = (env: [string, string][]) => env.filter(([k]) => k === "OTEL_BSP_SCHEDULE_DELAY").map(([, v]) => v);
    expect(delay(await startedWith({ otelScheduleDelay: "750" }, { langfuse: "receive" }))).toEqual(["750"]);
    const own = { langfuseKeys: true, langfuseUrls: at("https://langfuse.example"), otelScheduleDelay: "750" };
    expect(delay(await startedWith(own, { langfuse: "proxy" }))).toEqual(["750"]);
  });

  it("adds nothing when Auxin's receiver isn't running", async () => {
    expect(await startedWith({}, { langfuse: "receive" }, null)).toEqual([]);
  });

  it("leaves a service with its own keys alone", async () => {
    // From its .env or the shell, as the scan reports it.
    expect(langfuseVars(await startedWith({ langfuseKeys: true }, { langfuse: "receive" }))).toEqual([]);
    // Set on the service in Auxin. An address counts too: placeholder keys must not be sent there.
    for (const own of ["LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY", "LANGFUSE_BASE_URL", "LANGFUSE_HOST", "LANGFUSE_BASEURL"]) {
      const env: [string, string][] = [[own, "theirs"]];
      expect(await startedWith({}, { langfuse: "receive", env })).toEqual(env);
    }
  });

  it("needs the SDK, so a service whose .env wasn't read is never redirected", async () => {
    expect(await startedWith({ langfuse: undefined }, { langfuse: "receive" })).toEqual([]);
  });

  it("tells the interface what applies", () => {
    const state = (...args: Parameters<typeof setup>) => service(...args).langfuse;
    expect(state({}, {})).toBe("off");
    expect(state({}, { langfuse: "receive" })).toBe("receive");
    expect(state({ langfuseKeys: true }, { langfuse: "receive" })).toBe("own");
    expect(state({}, { env: [[" LANGFUSE_HOST ", "x"]] })).toBe("own");
    expect(state({ langfuse: false }, {})).toBeUndefined();
  });
});

describe("passing traces on to a service's own Langfuse", () => {
  const own: Partial<DetectedService> = { langfuseKeys: true, langfuseUrls: at("https://langfuse.example") };

  it("starts the service with Auxin's local address, and its own keys", async () => {
    const keys: [string, string][] = [
      ["LANGFUSE_PUBLIC_KEY", "pk-test"],
      ["LANGFUSE_SECRET_KEY", "sk-test"],
    ];
    const env = await startedWith(own, { langfuse: "proxy", env: keys });
    expect(proxy.mock.calls).toEqual([["https://langfuse.example"]]);
    expect(env).toEqual([
      ...keys,
      ["LANGFUSE_BASE_URL", "http://127.0.0.1:50123"],
      ["LANGFUSE_HOST", "http://127.0.0.1:50123"],
      ["LANGFUSE_BASEURL", "http://127.0.0.1:50123"],
      ["OTEL_SERVICE_NAME", "planner"],
      ["OTEL_BSP_SCHEDULE_DELAY", "200"],
    ]);
  });

  it("is off until switched on", async () => {
    expect(await startedWith(own, {})).toEqual([]);
    expect(await startedWith(own, { langfuse: "receive" })).toEqual([]);
    expect(proxy).not.toHaveBeenCalled();
  });

  it("works without Auxin's own receiver, and next to OpenTelemetry traces", async () => {
    expect(langfuseVars(await startedWith(own, { langfuse: "proxy" }, null))).toHaveLength(3);
    const names = (await startedWith({ ...own, otel: true }, { langfuse: "proxy" })).map(([k]) => k);
    expect(names).toContain("OTEL_EXPORTER_OTLP_ENDPOINT");
    expect(new Set(names).size).toBe(names.length);
  });

  it("replaces an address set on the service, and passes traces on to it", async () => {
    // LANGFUSE_BASE_URL comes first, as in the SDKs, unless it's empty.
    const env = await startedWith(own, {
      langfuse: "proxy",
      env: [
        ["LANGFUSE_HOST", "http://localhost:3000"],
        ["LANGFUSE_BASE_URL", " "],
      ],
    });
    expect(proxy).toHaveBeenCalledWith("http://localhost:3000");
    expect(langfuseVars(env).map(([, v]) => v)).toEqual(Array(3).fill("http://127.0.0.1:50123"));
  });

  it("goes by the variable the SDK prefers, wherever it is set", async () => {
    const url = (langfuseUrls: [string, string][], env: [string, string][]) => service({ langfuseKeys: true, langfuseUrls }, { env }).langfuseUrl;
    const cloud: [string, string] = ["LANGFUSE_BASE_URL", "https://cloud.langfuse.com"];
    const old: [string, string] = ["LANGFUSE_HOST", "http://old.example"];
    // Set in Auxin, but the SDK never gets to it.
    expect(url([cloud], [["LANGFUSE_HOST", "http://localhost:3000"]])).toBe("https://cloud.langfuse.com");
    expect(url([old], [["LANGFUSE_BASE_URL", "http://localhost:3000"]])).toBe("http://localhost:3000");
    // The same variable in both places: .env loaders keep the one the service was started with, even if empty.
    expect(url([cloud], [["LANGFUSE_BASE_URL", "http://localhost:3000"]])).toBe("http://localhost:3000");
    expect(url([old, cloud], [["LANGFUSE_BASE_URL", ""]])).toBe("http://old.example");

    await startedWith({ langfuseKeys: true, langfuseUrls: [cloud] }, { langfuse: "proxy", env: [["LANGFUSE_HOST", "http://localhost:3000"]] });
    expect(proxy.mock.calls).toEqual([["https://cloud.langfuse.com"]]);
  });

  it("uses the last of two rows for the same variable, as the started service does", () => {
    const url = (...env: [string, string][]) => service(own, { env }).langfuseUrl;
    expect(url(["LANGFUSE_HOST", "http://first.example"], ["LANGFUSE_HOST ", "http://last.example"], ["LANGFUSE_BASE_URL", ""])).toBe("http://last.example");
    // Emptied by the last row, so the SDK goes on to the next variable.
    expect(url(["LANGFUSE_BASE_URL", "http://first.example"], ["LANGFUSE_BASE_URL", ""], ["LANGFUSE_HOST", "http://last.example"])).toBe("http://last.example");
  });

  it("goes by the order of the SDK's language", async () => {
    const host: [string, string] = ["LANGFUSE_HOST", "http://localhost:3000"];
    const baseurl: [string, string] = ["LANGFUSE_BASEURL", "https://us.cloud.langfuse.com"];
    const url = (langfuseJs: boolean, ...langfuseUrls: [string, string][]) => service({ langfuseKeys: true, langfuseJs, langfuseUrls }, {}).langfuseUrl;
    // The JavaScript SDKs never read LANGFUSE_HOST, and the Python ones never read LANGFUSE_BASEURL.
    expect(url(true, host, baseurl)).toBe("https://us.cloud.langfuse.com");
    expect(url(false, host, baseurl)).toBe("http://localhost:3000");
    // Both read this one first.
    for (const js of [true, false]) expect(url(js, host, baseurl, ["LANGFUSE_BASE_URL", "http://first.example"])).toBe("http://first.example");
    // Nothing else is set, so the service's own code may be what reads it.
    expect(url(true, host)).toBe("http://localhost:3000");

    await startedWith({ langfuseKeys: true, langfuseJs: true, langfuseUrls: [baseurl] }, { langfuse: "proxy", env: [host] });
    expect(proxy.mock.calls).toEqual([["https://us.cloud.langfuse.com"]]);
  });

  it("knows where a service's traces go", () => {
    const url = (address?: string, env: [string, string][] = []) =>
      service({ langfuseKeys: true, langfuseUrls: address ? at(address) : [] }, { env }).langfuseUrl;
    // The SDKs' own default.
    expect(url()).toBe("https://cloud.langfuse.com");
    expect(url("https://us.cloud.langfuse.com/")).toBe("https://us.cloud.langfuse.com");
    expect(url("https://langfuse.example", [["LANGFUSE_BASE_URL", "http://mine.example"]])).toBe("http://mine.example");
    // It's shown on screen, so it never has a login in it.
    expect(url("https://user:hunter2@tools.example/langfuse/?token=abc")).toBe("https://tools.example/langfuse");
    for (const bad of ["langfuse.example", "localhost:3000", "${LANGFUSE}", "ftp://langfuse.example"]) expect(url(bad)).toBeUndefined();
  });

  it("keeps the path of the address, which the SDK puts before its own", async () => {
    const env = await startedWith({ langfuseKeys: true, langfuseUrls: at("https://tools.example/langfuse/") }, { langfuse: "proxy" });
    expect(env).toContainEqual(["LANGFUSE_BASE_URL", "http://127.0.0.1:50123/langfuse"]);
  });

  it("leaves the service's settings alone when the pass-through can't start, and says so", async () => {
    proxy.mockRejectedValueOnce("Couldn't open a local port");
    const env: [string, string][] = [["LANGFUSE_BASE_URL", "http://user:hunter2@localhost:3000"]];
    expect(await startedWith(own, { langfuse: "proxy", env })).toEqual(env);
    const log = getLogs("planner").map((l) => l.text);
    expect(log[log.length - 1]).toContain("Couldn't open a local port");
    expect(log.join()).not.toContain("hunter2");
  });

  it("tells the interface what applies", () => {
    expect(service(own, {}).langfuse).toBe("own");
    expect(service(own, { langfuse: "proxy" }).langfuse).toBe("proxy");
    // Nowhere to pass traces on to.
    expect(service({ ...own, langfuseUrls: at("nonsense") }, { langfuse: "proxy" }).langfuse).toBe("own");
    // Its keys are gone: it never starts sending placeholders or prompts to Langfuse's cloud by itself.
    expect(service({}, { langfuse: "proxy" }).langfuse).toBe("off");
  });
});
