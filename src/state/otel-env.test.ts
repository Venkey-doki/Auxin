import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({ api: { start: vi.fn(async () => undefined) } }));

import { api } from "../lib/api";
import type { DetectedService } from "../lib/types";
import { selectServices, serviceForSpan, startService, useStore, withOtelEnv } from "./store";

describe("withOtelEnv", () => {
  it("points the exporter at Auxin, and leaves the service's own settings alone", () => {
    expect(
      withOtelEnv(
        [
          ["OTEL_SERVICE_NAME", "custom"],
          ["PORT", "4000"],
        ],
        "api",
        4318,
      ),
    ).toEqual([
      ["OTEL_SERVICE_NAME", "custom"],
      ["PORT", "4000"],
      ["OTEL_EXPORTER_OTLP_ENDPOINT", "http://127.0.0.1:4318"],
      ["OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf"],
      ["OTEL_BSP_SCHEDULE_DELAY", "200"],
    ]);
  });

  it("asks for spans to be sent within 200 ms, unless the service sets its own delay", () => {
    expect(withOtelEnv([], "api", 4318)).toContainEqual(["OTEL_BSP_SCHEDULE_DELAY", "200"]);
    const own = withOtelEnv([["OTEL_BSP_SCHEDULE_DELAY", "1000"]], "api", 4318);
    expect(own.filter(([k]) => k === "OTEL_BSP_SCHEDULE_DELAY")).toEqual([["OTEL_BSP_SCHEDULE_DELAY", "1000"]]);
  });

  it("adds nothing when the receiver isn't running", () => {
    expect(withOtelEnv([["A", "1"]], "api", null)).toEqual([["A", "1"]]);
  });
});

describe("a service's own OpenTelemetry settings", () => {
  const detected = (id: string, extra: Partial<DetectedService>): DetectedService =>
    ({
      id,
      name: id,
      path: `/w/${id}`,
      kind: "node",
      framework: null,
      suggestions: [],
      defaultCommand: null,
      venv: null,
      portHint: null,
      otel: true,
      ...extra,
    }) as DetectedService;
  const services = (overrides: Record<string, { otel?: boolean }> = {}) =>
    selectServices({
      detected: [detected("api", {}), detected("billing", { otelEndpoint: true, otelServiceName: "billing-svc" })],
      config: { version: 1, activeWorkspaceId: "w", workspaces: [{ id: "w", overrides, manual: [], hidden: [] }] },
    } as never);

  it("leaves traces off for a service whose .env exports elsewhere, unless switched on", () => {
    expect(services().map((s) => [s.name, s.sendTraces])).toEqual([
      ["api", true],
      ["billing", false],
    ]);
    expect(services({ billing: { otel: true } })[1].sendTraces).toBe(true);
  });

  it("starts it with the span delay from its .env, unless one is set in Auxin", async () => {
    const delays = async (env: [string, string][]) => {
      useStore.setState({
        detected: [detected("api", { defaultCommand: "npm start", otelScheduleDelay: "1000" })],
        config: {
          version: 1,
          activeWorkspaceId: "w",
          workspaces: [{ id: "w", root: "/w", name: "w", overrides: { api: { env } }, manual: [], hidden: [], groups: [] }],
        },
        otel: { port: 4318, fallback: false, error: null, spans: 0 },
        runtime: {},
      });
      vi.mocked(api.start).mockClear();
      await startService("api");
      return vi
        .mocked(api.start)
        .mock.calls[0][0].env.filter(([k]) => k === "OTEL_BSP_SCHEDULE_DELAY")
        .map(([, v]) => v);
    };
    expect(await delays([])).toEqual(["1000"]);
    expect(await delays([["OTEL_BSP_SCHEDULE_DELAY", "50"]])).toEqual(["50"]);
  });

  it("matches spans by the name the service gives itself", () => {
    const list = services();
    expect(serviceForSpan(list, "Billing-Svc")?.id).toBe("billing");
    expect(serviceForSpan(list, "billing")?.id).toBe("billing");
    expect(serviceForSpan(list, "api")?.id).toBe("api");
    expect(withOtelEnv([], list[1].spanName, 4318)).toContainEqual(["OTEL_SERVICE_NAME", "billing-svc"]);
  });
});
