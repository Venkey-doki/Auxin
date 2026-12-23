// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({ read: (_path: string): Promise<string> => Promise.reject("no file"), writes: [] as [string, string][] }));
vi.mock("../lib/api", () => ({
  api: {
    auxinRead: vi.fn((_root: string, path: string) => disk.read(path)),
    auxinWrite: vi.fn(async (_root: string, path: string, text: string) => void disk.writes.push([path, text])),
    discoverTopology: vi.fn(async () => ({
      nodes: [{ key: "cache", kind: "cache", label: "cache", tech: "redis", endpoint: "localhost:6379", evidence: [] }],
      edges: [],
    })),
  },
}));

import { useFlows } from "../flows/store";
import { useStore } from "../state/store";
import { emptyTopology, removeNode, type Observation } from "./model";
import { knownNodes, loadTopology, recordObserved, useMap } from "./store";

const ROOT = "/w";
const emails = { key: "sqs@emails", kind: "queue" as const, label: "emails", tech: "sqs" };
const used = (from: string): Omit<Observation, "lastSeen"> => ({ from, to: emails.key, source: "otel", detail: "", node: emails });
const observed = () => useMap.getState().observed;
/** Files as they are on disk; anything else doesn't exist. */
const onDisk = (files: Record<string, string>) => (disk.read = async (path) => files[path] ?? Promise.reject("no file"));

beforeEach(() => {
  vi.useFakeTimers();
  disk.writes = [];
  onDisk({});
  useStore.setState({ config: { version: 1, activeWorkspaceId: "w", workspaces: [] }, detected: [], runtime: {} });
  useFlows.setState({ root: ROOT, flows: {} });
  useMap.setState({ root: ROOT, file: emptyTopology(), observed: [], discovery: { nodes: [], edges: [] }, discovering: false, broken: null });
});
afterEach(async () => {
  await vi.runAllTimersAsync();
  vi.useRealTimers();
});

describe("what runs showed, on disk", () => {
  it("is written with its nodes, and read again when Auxin starts", async () => {
    recordObserved(ROOT, [used("api")]);
    await vi.advanceTimersByTimeAsync(1000);
    const [[path, text]] = disk.writes;
    expect(path).toBe("runs/observed.json");
    useMap.setState({ observed: [] });
    onDisk({ [path]: text });
    await loadTopology(ROOT);
    expect(observed()).toEqual([expect.objectContaining({ from: "api", to: "sqs@emails", node: emails })]);
  });

  it.each(["[{", "{}", "null"])("a file that can't be used takes nothing off the map, and the next run writes a good one: %s", async (text) => {
    recordObserved(ROOT, [used("api")]);
    await vi.advanceTimersByTimeAsync(1000);
    onDisk({ "runs/observed.json": text });
    const before = observed();
    await loadTopology(ROOT);
    expect(observed()).toBe(before);
    recordObserved(ROOT, [used("worker")]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(JSON.parse(disk.writes[1][1])).toHaveLength(2);
  });

  it("a reload that reads the file just before it's written doesn't undo what was just seen", async () => {
    const old = JSON.stringify([{ ...used("web"), lastSeen: new Date().toISOString() }]);
    let answer: (text: string) => void = () => undefined;
    disk.read = (path) => (path === "runs/observed.json" ? new Promise((r) => (answer = r)) : Promise.reject("no file"));
    const loading = loadTopology(ROOT);
    recordObserved(ROOT, [used("api")]);
    await vi.advanceTimersByTimeAsync(1000);
    answer(old);
    await loading;
    expect(
      observed()
        .map((o) => o.from)
        .sort(),
    ).toEqual(["api", "web"]);
  });

  it("our own write coming back through the file watcher changes nothing", async () => {
    recordObserved(ROOT, [used("api")]);
    await vi.advanceTimersByTimeAsync(1000);
    onDisk({ "runs/observed.json": disk.writes[0][1] });
    const before = observed();
    await loadTopology(ROOT);
    expect(observed()).toBe(before);
  });
});

describe("knownNodes", () => {
  it("copes with a node in topology.json that has no label", async () => {
    onDisk({ "topology.json": '{"nodes":[{"key":"stripe","kind":"external"}]}' });
    useStore.setState({ detected: [{ id: "/w/api", name: "api", path: "/w/api", kind: "node", suggestions: [], defaultCommand: "x" }] as never });
    useStore.setState({
      config: { version: 1, activeWorkspaceId: "w", workspaces: [{ id: "w", root: ROOT, name: "w", overrides: {}, manual: [], hidden: [], groups: [] }] },
    });
    await loadTopology(ROOT);
    recordObserved(ROOT, [used("api")]);
    expect(knownNodes().map((n) => [n.key, n.label])).toEqual([
      ["api", "api"],
      ["sqs@emails", "emails"],
      ["stripe", "stripe"],
    ]);
  });

  it("is what files, runs and you put on the map, with what you removed", async () => {
    useMap.setState({ discovery: null });
    await loadTopology(ROOT);
    await vi.advanceTimersByTimeAsync(0);
    useStore.setState({ detected: [{ id: "/w/api", name: "api", path: "/w/api", kind: "node", suggestions: [], defaultCommand: "x" }] as never });
    useStore.setState({
      config: { version: 1, activeWorkspaceId: "w", workspaces: [{ id: "w", root: ROOT, name: "w", overrides: {}, manual: [], hidden: [], groups: [] }] },
    });
    recordObserved(ROOT, [used("api")]);
    useMap.setState({ file: removeNode(emptyTopology(), "cache") });
    expect(knownNodes().map((n) => n.key)).toEqual(["api", "cache", "sqs@emails"]);
  });
});
