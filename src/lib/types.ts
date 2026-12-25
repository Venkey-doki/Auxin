export type ProcStatus = "stopped" | "starting" | "running" | "stopping" | "exited" | "crashed";

export interface CommandSuggestion {
  label: string;
  command: string;
  source: string;
}

/** What the Rust scanner reports for a folder. */
export interface DetectedService {
  id: string;
  name: string;
  path: string;
  kind: string;
  framework: string | null;
  suggestions: CommandSuggestion[];
  defaultCommand: string | null;
  venv: string | null;
  portHint: number | null;
  /** Its dependencies include an OpenTelemetry SDK. */
  otel?: boolean;
  /** Its own `.env` points the OTel exporter somewhere. */
  otelEndpoint?: boolean;
  /** `OTEL_BSP_SCHEDULE_DELAY` from its own `.env`. */
  otelScheduleDelay?: string | null;
  /** `OTEL_SERVICE_NAME` from its own `.env`. */
  otelServiceName?: string | null;
  /** Its dependencies include the Langfuse SDK. */
  langfuse?: boolean;
  /** That is the JavaScript SDK, not the Python one. */
  langfuseJs?: boolean;
  /** It has a Langfuse key of its own, in its `.env` or your shell. */
  langfuseKeys?: boolean;
  /** The Langfuse addresses from the same places, each with its variable. */
  langfuseUrls?: [string, string][];
}

/** How to tell that a service a group just started is ready for the ones after it. */
export type ReadyRule =
  /** It listens on its port; without a known port, it has stayed up for 2 s. */
  | { kind: "auto" }
  | { kind: "port"; port: number }
  /** It printed this text (plain text, any case). */
  | { kind: "log"; text: string }
  | { kind: "delay"; ms: number }
  /** It finished with code 0, like a migration. */
  | { kind: "exit" };

/** User edits layered over detection; keyed by service id (its path). */
export interface ServiceOverride {
  name?: string;
  command?: string;
  /** Commands the user saved for this service, offered alongside detected ones. */
  savedCommands?: string[];
  cwd?: string;
  env?: [string, string][];
  useVenv?: boolean;
  color?: number;
  /** Port the service last announced in its logs; used while it's stopped, if nothing else says which it is. */
  lastPort?: number;
  /** Send its OpenTelemetry traces to Auxin (defaults to on when it uses an SDK). */
  otel?: boolean;
  /** When a group start counts it as ready (defaults to automatic). */
  ready?: ReadyRule;
  /** Receive its Langfuse SDK's traces in Auxin, or pass them on to its own Langfuse as well (absent = off). */
  langfuse?: "receive" | "proxy";
  /** Show its steps while they run, with a small file of Auxin's loaded into it (absent = off). */
  live?: boolean;
}

export interface ManualService {
  id: string;
  name: string;
  path: string;
}

export type GroupLayout = "columns" | "grid" | "merged";

export interface Group {
  id: string;
  name: string;
  serviceIds: string[];
  layout: GroupLayout;
  /** Start order: each stage starts once the one before is ready. Absent: all start together. */
  stages?: string[][];
}

/**
 * Before 2026-10-24 a "flow" was a set of services started in order. Those are
 * migrated to groups on load; this shape exists only to read old configs.
 */
export interface LegacyFlow {
  id: string;
  name: string;
  steps: { serviceId: string }[];
}

export interface Workspace {
  id: string;
  root: string;
  name: string;
  overrides: Record<string, ServiceOverride>;
  manual: ManualService[];
  hidden: string[];
  groups: Group[];
  /** Legacy launch-set flows, migrated to groups on boot. */
  flows?: LegacyFlow[];
  /** Selected environment for request flows (`.auxin/env/<name>.json`). */
  activeEnv?: string;
  /** You allowed the map to read source code here (off until then; per machine, never in the repo). */
  codeScan?: boolean;
}

export interface Config {
  version: 1;
  workspaces: Workspace[];
  activeWorkspaceId: string | null;
}

/** A service as the UI sees it: detection merged with overrides. */
export interface Service {
  id: string;
  index: number;
  name: string;
  path: string;
  kind: string;
  framework: string | null;
  command: string;
  detectedCommand: string | null;
  suggestions: CommandSuggestion[];
  savedCommands: string[];
  cwd: string;
  env: [string, string][];
  venv: string | null;
  useVenv: boolean;
  color: number;
  portHint: number | null;
  manual: boolean;
  /** Uses an OpenTelemetry SDK (detected). */
  otel: boolean;
  /** Its own `.env` already points its exporter somewhere, so Auxin leaves it alone unless told to. */
  otelEndpoint: boolean;
  /** How long it holds finished spans, in ms, when its own `.env` says so. */
  spanDelay?: string;
  /** The name its spans carry: its own `OTEL_SERVICE_NAME`, else its name in Auxin. */
  spanName: string;
  /** Started with its trace exporter pointed at Auxin. */
  sendTraces: boolean;
  /**
   * Its Langfuse SDK, if it has one. `receive`: started with the SDK pointed at Auxin. `own`: it has
   * settings of its own (`.env`, your shell or its variables here), so Auxin leaves it alone. `proxy`:
   * it has settings of its own, and Auxin shows its traces while passing everything on.
   */
  langfuse?: "off" | "receive" | "own" | "proxy";
  /** Where its own settings send its traces, with no login in it. Undefined if that isn't a web address. */
  langfuseUrl?: string;
  /** Its steps are to show while they run. Has an effect only where `canShowLive`. */
  live?: boolean;
}

export interface Runtime {
  status: ProcStatus;
  pid?: number;
  code?: number | null;
  startedAt?: number;
  port?: number;
  lastLine?: string;
  error?: string;
  /** Started in a terminal with `auxin run`: Auxin can't stop it and doesn't see its output. Only while it runs. */
  external?: boolean;
}

export type View =
  { type: "overview" } | { type: "service"; id: string } | { type: "group"; id: string } | { type: "flow"; id: string } | { type: "map" } | { type: "traces" };
