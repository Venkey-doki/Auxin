import { describe, expect, it } from "vitest";
import type { Group } from "../lib/types";
import { launchStages, normalizeStages, type LaunchDeps } from "./launch";

const group = (serviceIds: string[], stages?: string[][]): Group => ({ id: "g", name: "g", serviceIds, layout: "columns", stages });

describe("normalizeStages", () => {
  it("starts everything together when no order was set", () => {
    expect(normalizeStages(group(["a", "b"]))).toEqual([["a", "b"]]);
  });

  it("drops services that left the group, and the stages they leave empty", () => {
    expect(normalizeStages(group(["a", "c"], [["a", "gone"], ["gone-too"], [], ["c"]]))).toEqual([["a"], ["c"]]);
  });

  it("puts services added since into the last stage", () => {
    expect(normalizeStages(group(["new", "a", "b", "newer"], [["a"], ["b"]]))).toEqual([["a"], ["b", "new", "newer"]]);
    expect(normalizeStages(group(["new"], [["gone"]]))).toEqual([["new"]]);
  });

  it("keeps the first place of a service listed twice", () => {
    expect(
      normalizeStages(
        group(
          ["a", "b", "a"],
          [
            ["a", "a"],
            ["b", "a"],
          ],
        ),
      ),
    ).toEqual([["a"], ["b"]]);
  });

  it("has no stages for an empty group, and leaves the group as it was", () => {
    expect(normalizeStages(group([]))).toEqual([]);
    const g = group(["a", "b"], [["a"]]);
    normalizeStages(g);
    expect(g).toEqual(group(["a", "b"], [["a"]]));
  });
});

/** Services become ready, or fail, when the test says so. */
function stack(opts: { cannotStart?: string[] } = {}) {
  const calls: string[] = [];
  const waits = new Map<string, (r: { ok: true } | { ok: false; why: string }) => void>();
  let cancelled = false;
  const deps: LaunchDeps = {
    start: async (id) => {
      calls.push(id);
      return !opts.cannotStart?.includes(id);
    },
    waitReady: (id) => new Promise((resolve) => waits.set(id, resolve)),
    cancelled: () => cancelled,
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return {
    deps,
    started: async () => {
      await settle();
      return [...calls];
    },
    ready: (id: string) => waits.get(id)!({ ok: true }),
    fail: (id: string, why: string) => waits.get(id)!({ ok: false, why }),
    cancel: () => (cancelled = true),
  };
}

describe("launchStages", () => {
  it("starts a stage in parallel, and the next only when all of it is ready", async () => {
    const s = stack();
    const result = launchStages([["db", "cache"], ["api"]], s.deps);
    expect(await s.started()).toEqual(["db", "cache"]);
    s.ready("db");
    expect(await s.started()).toEqual(["db", "cache"]);
    s.ready("cache");
    expect(await s.started()).toEqual(["db", "cache", "api"]);
    s.ready("api");
    expect(await result).toEqual({ status: "ready" });
  });

  it("stops at a failure right away and says what never started", async () => {
    const s = stack();
    const result = launchStages([["db"], ["orders", "auth"], ["api"], ["web"]], s.deps);
    await s.started();
    s.ready("db");
    await s.started();
    // "auth" is still getting ready: its answer isn't waited for.
    s.fail("orders", "orders crashed with exit code 1");
    expect(await result).toEqual({ status: "failed", serviceId: "orders", why: "orders crashed with exit code 1", notStarted: ["api", "web"] });
    expect(await s.started()).toEqual(["db", "orders", "auth"]);
  });

  it("counts services of the same stage that couldn't start as not started", async () => {
    const s = stack({ cannotStart: ["orders", "auth"] });
    const result = await launchStages([["orders", "auth", "db"], ["api"]], s.deps);
    expect(result).toMatchObject({ status: "failed", serviceId: "orders", notStarted: ["auth", "api"] });
  });

  it("starts nothing more once cancelled, whatever the running stage does", async () => {
    for (const finish of ["ready", "fail"] as const) {
      const s = stack();
      const result = launchStages([["db"], ["api"]], s.deps);
      await s.started();
      s.cancel();
      s[finish]("db", "stopped");
      expect(await result).toEqual({ status: "cancelled" });
      expect(await s.started()).toEqual(["db"]);
    }
  });

  it("does nothing when cancelled before it began", async () => {
    const s = stack();
    s.cancel();
    expect(await launchStages([["db"]], s.deps)).toEqual({ status: "cancelled" });
    expect(await s.started()).toEqual([]);
  });

  it("is ready at once when there is nothing to start", async () => {
    expect(await launchStages([], stack().deps)).toEqual({ status: "ready" });
  });

  it("passes on an error instead of waiting forever", async () => {
    const s = stack();
    const broken: LaunchDeps = { ...s.deps, waitReady: () => Promise.reject(new Error("boom")) };
    await expect(launchStages([["db", "api"]], broken)).rejects.toThrow("boom");
  });
});
