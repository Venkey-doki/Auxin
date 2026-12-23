import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({ api: { start: vi.fn(async () => 1) } }));

import { api } from "../lib/api";
import type { DetectedService, ServiceOverride } from "../lib/types";
import { selectServices, startService, useStore } from "./store";

const start = vi.mocked(api.start);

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
const langfuseVars = (env: [string, string][]) => env.filter(([k]) => k.startsWith("LANGFUSE_"));

beforeEach(() => start.mockClear());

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
    const state = (...args: Parameters<typeof setup>) => {
      setup(...args);
      return selectServices(useStore.getState())[0].langfuse;
    };
    expect(state({}, {})).toBe("off");
    expect(state({}, { langfuse: "receive" })).toBe("receive");
    expect(state({ langfuseKeys: true }, { langfuse: "receive" })).toBe("own");
    expect(state({}, { env: [[" LANGFUSE_HOST ", "x"]] })).toBe("own");
    expect(state({ langfuse: false }, {})).toBeUndefined();
  });
});
